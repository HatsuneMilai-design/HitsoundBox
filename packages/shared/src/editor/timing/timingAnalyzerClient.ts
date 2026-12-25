import {
  analyzeTimingFromFeatures, convertAudioResultToMapTime, createTimingFeatureExtractor,
  type ExtractedTimingFeatures,
} from './timingAnalyzer';
import type {
  AnalyzerAudioBufferLike, TimingAnalysisResult, TimingAnalyzerRunOptions,
  TimingWorkerInMessage, TimingWorkerOutMessage,
} from './timingAnalyzerTypes';

interface AnalyzerWorker {
  onmessage: ((event: MessageEvent<TimingWorkerOutMessage>) => void) | null;
  onerror: ((event: ErrorEvent) => void) | null;
  onmessageerror?: ((event: MessageEvent) => void) | null;
  postMessage(data: TimingWorkerInMessage, transfer?: Transferable[]): void;
  terminate(): void;
}

type WorkerFactory = () => AnalyzerWorker;
type AudioKey = string | number;
const abortError = () => new DOMException('分析已取消', 'AbortError');
const extracting = '正在分块提取音频特征…';

function readChunk(buffer: AnalyzerAudioBufferLike, start: number, end: number) {
  return Array.from({ length: buffer.numberOfChannels }, (_, c) =>
    new Float32Array(buffer.getChannelData(c).subarray(start, end)));
}

export class TimingAnalyzerClient {
  private readonly factory?: WorkerFactory;
  private disposed = false;
  private generation = 0;
  private key?: AudioKey;
  private worker?: AnalyzerWorker;
  private features?: ExtractedTimingFeatures;
  private rejectActive?: (error: Error) => void;

  constructor(options: { workerFactory?: WorkerFactory } | WorkerFactory = {}) {
    this.factory = typeof options === 'function' ? options : options.workerFactory;
  }

  async analyze(buffer: AnalyzerAudioBufferLike, audioKey: AudioKey, options: TimingAnalyzerRunOptions) {
    this.cancel();
    if (this.disposed) throw new Error('TimingAnalyzerClient disposed');
    if (options.signal?.aborted) throw abortError();
    this.worker = this.factory ? this.factory() : typeof Worker === 'undefined' ? undefined
      : new Worker(new URL('./timingAnalyzer.worker.ts', import.meta.url), { type: 'module' });
    this.key = audioKey;
    return this.run(audioKey, options, buffer);
  }

  async recompute(audioKey: AudioKey, options: TimingAnalyzerRunOptions) {
    if (this.disposed) throw new Error('TimingAnalyzerClient disposed');
    if (this.key !== audioKey || this.rejectActive || (!this.worker && !this.features)) {
      this.cancel();
      throw new Error('No cached features for this audio');
    }
    if (options.signal?.aborted) throw abortError();
    return this.run(audioKey, options);
  }

  private run(key: AudioKey, options: TimingAnalyzerRunOptions, buffer?: AnalyzerAudioBufferLike) {
    const requestId = ++this.generation;
    const worker = this.worker;
    const { mode, knownBpm, knownOffsetMs, signal, onProgress } = options;
    const audioOffsetMs = options.audioOffsetMs ?? 21;
    const params = { mode, knownBpm, knownOffsetAudioMs: knownOffsetMs === undefined ? undefined : knownOffsetMs + audioOffsetMs };
    return new Promise<TimingAnalysisResult>((resolve, reject) => {
      const current = () => this.generation === requestId && this.key === key && this.rejectActive === fail;
      const abort = () => { if (current()) this.cancel(); };
      // The panel aborts its previous controller even after success. Detach it
      // and release the PCM closure while keeping the feature cache warm.
      const detach = () => {
        signal?.removeEventListener('abort', abort);
        this.rejectActive = undefined;
        if (worker) worker.onmessage = worker.onerror = worker.onmessageerror = null;
      };
      const fail = (error: Error) => {
        detach();
        this.release();
        reject(error);
      };
      const finish = (raw: TimingAnalysisResult) => {
        onProgress?.(1, '分析完成');
        if (!current()) return;
        const result = convertAudioResultToMapTime(raw, audioOffsetMs);
        detach();
        resolve(result);
      };
      this.rejectActive = fail;
      signal?.addEventListener('abort', abort, { once: true });
      try {
        const total = buffer?.getChannelData(0).length ?? 0;
        const size = buffer ? Math.max(1, Math.round(4 * buffer.sampleRate)) : 0;
        if (!worker) {
          void (async () => {
            try {
              if (buffer) {
                const extractor = createTimingFeatureExtractor(buffer.sampleRate, buffer.numberOfChannels, buffer.duration * 1000);
                let sliceStart = performance.now();
                for (let i = 0; i < total; i += size) {
                  extractor.pushChunk(readChunk(buffer, i, i + size), i);
                  onProgress?.(0.85 * Math.min(total, i + size) / total, extracting);
                  if (!current()) return;
                  if (i + size < total && performance.now() - sliceStart >= 12) {
                    await new Promise<void>(resolve => setTimeout(resolve, 0));
                    if (!current()) return;
                    sliceStart = performance.now();
                  }
                }
                this.features = extractor.finalize();
              }
              if (!this.features) throw new Error('No cached features');
              finish(analyzeTimingFromFeatures(this.features, params));
            } catch (error) {
              if (current()) fail(error instanceof Error ? error : new Error(String(error)));
            }
          })();
          return;
        }

        const inFlight = new Set<number>();
        let start = 0, index = 0, submitted = false;
        const pump = () => {
          if (!buffer || submitted) return;
          while (current() && start < total && inFlight.size < 2) {
            const startSample = start;
            const chunkIndex = index++;
            start = Math.min(start + size, total);
            const channels = readChunk(buffer, startSample, start);
            inFlight.add(chunkIndex);
            worker.postMessage({ type: 'chunk', requestId, chunkIndex, startSample, channels },
              channels.map(c => c.buffer));
          }
          if (current() && !submitted && start === total && !inFlight.size) {
            submitted = true;
            worker.postMessage({ type: 'finalize', requestId, ...params });
          }
        };
        worker.onerror = e => { if (current()) fail(new Error(e.message || 'Timing worker failed')); };
        worker.onmessageerror = () => { if (current()) fail(new Error('Invalid worker message')); };
        worker.onmessage = ({ data }) => {
          if (!current() || data.requestId !== requestId) return;
          try {
            switch (data.type) {
              case 'ack':
                if (!inFlight.delete(data.chunkIndex)) return;
                onProgress?.(data.progress, extracting);
                pump();
                break;
              case 'progress': onProgress?.(data.progress, data.stage); break;
              case 'result': finish(data.result); break;
              case 'error': fail(new Error(data.message)); break;
            }
          } catch (error) {
            if (current()) fail(error instanceof Error ? error : new Error(String(error)));
          }
        };
        if (buffer) {
          worker.postMessage({ type: 'init', requestId, sampleRate: buffer.sampleRate,
            numberOfChannels: buffer.numberOfChannels, durationMs: buffer.duration * 1000, totalSamples: total });
          pump();
        } else {
          worker.postMessage({ type: 'recompute', requestId, ...params });
        }
      } catch (error) {
        if (current()) fail(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  private release() {
    this.worker?.terminate();
    this.worker = this.features = this.key = undefined;
  }

  cancel(): void {
    if (this.rejectActive) this.rejectActive(abortError());
    else this.release();
  }

  dispose(): void {
    this.disposed = true;
    this.cancel();
  }
}

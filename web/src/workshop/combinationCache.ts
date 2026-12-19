import { TrackRenderCache } from '@shared/workshop/trackRender';
import { renderCombination, type CollectionInput, type RenderedCombination, type RenderOptions } from './combination';

const sourceIds = new WeakMap<AudioBuffer, number>(); let sourceSerial = 0;
/** 文件名／署名不改变PCM；位置、音高、音量、效果、顺序和源PCM都参与身份。 */
export function combinationAudioKey(inputs: readonly CollectionInput[], bypass = false): string {
  return JSON.stringify([bypass, inputs.filter(input => input.included).map(input => {
    let source = input.sample ? sourceIds.get(input.sample) : 0;
    if (input.sample && source === undefined) { source = ++sourceSerial; sourceIds.set(input.sample, source); }
    const patch = JSON.stringify(input.patch, (key, value) => ['name', 'target'].includes(key) ? undefined : value);
    return [input.id, source, input.note, input.gain, patch];
  })]);
}
interface Progress { label: string; done: number; total: number }
interface Consumer { reject(error: unknown): void; progress?: RenderOptions['progress'] }
interface Job { controller: AbortController; consumers: Set<Consumer>; promise: Promise<RenderedCombination>; settled: boolean; progress?: Progress }

/** 每个工坊实例仅保留最近一份完整混音，最多24 MiB；预检／试听／导出不各算一遍。 */
export class CombinationRenderCache {
  readonly tracks = new TrackRenderCache();
  private completed: { key: string; result: RenderedCombination } | null = null;
  private jobs = new Map<string, Job>();
  private latest: string | null = null;
  private readonly maxBytes: number;
  constructor(maxBytes = 24 * 1024 * 1024) { this.maxBytes = maxBytes; this.tracks.resize(maxBytes); }

  /** 声音参数改变时释放旧结果，但不取消已经固定快照的导出。 */
  retain(key: string): void {
    this.latest = key;
    if (this.completed?.key !== key) {
      this.completed = null;
      this.tracks.resize(this.maxBytes);
    }
  }
  clear(): void {
    this.latest = null; this.completed = null;
    this.tracks.clear();
    this.tracks.resize(this.maxBytes);
    for (const job of this.jobs.values()) {
      job.controller.abort();
      for (const consumer of [...job.consumers]) consumer.reject(new DOMException('混音任务已取消', 'AbortError'));
    }
    this.jobs.clear();
  }
  /** 调用方由combination.ts先校验并固定全部参数；缓存命中不能绕过输入预算。 */
  render(inputs: readonly CollectionInput[], options: RenderOptions): Promise<RenderedCombination> {
    options.signal?.throwIfAborted();
    const key = combinationAudioKey(inputs, options.bypass);
    this.retain(key);
    if (options.bypass) this.tracks.clear();
    if (!options.bypass && this.completed?.key === key) {
      options.progress?.('复用已生成的混音', inputs.length, inputs.length);
      return Promise.resolve(this.completed.result);
    }
    let job = this.jobs.get(key);
    if (!job) {
      const controller = new AbortController();
      const pending: Job = { controller, consumers: new Set(), settled: false, promise: Promise.resolve().then(async () => {
        const result = await renderCombination(inputs, { tracks: this.tracks, signal: controller.signal, bypass: options.bypass, progress: (label, done, total) => {
          pending.progress = { label, done, total };
          for (const consumer of pending.consumers) consumer.progress?.(label, done, total);
        } });
        controller.signal.throwIfAborted();
        const bytes = result.buffer.length * result.buffer.numberOfChannels * Float32Array.BYTES_PER_ELEMENT;
        if (!options.bypass && this.latest === key && bytes <= this.maxBytes) {
          this.completed = { key, result };
          this.tracks.resize(this.maxBytes - bytes);
        }
        return result;
      }).finally(() => {
        pending.settled = true;
        if (this.jobs.get(key) === pending) this.jobs.delete(key);
      }) };
      this.jobs.set(key, pending); job = pending;
    }
    return this.subscribe(key, job, options);
  }
  private subscribe(key: string, job: Job, options: RenderOptions): Promise<RenderedCombination> {
    return new Promise((resolve, reject) => {
      let finished = false;
      const finish = (error?: unknown, result?: RenderedCombination) => {
        if (finished) return;
        finished = true; options.signal?.removeEventListener('abort', abort); job.consumers.delete(consumer);
        if (!job.settled && !job.consumers.size) {
          if (this.jobs.get(key) === job) this.jobs.delete(key);
          job.controller.abort();
        }
        if (error !== undefined) reject(error); else resolve(result!);
      };
      const consumer: Consumer = { reject: error => finish(error), progress: options.progress };
      const abort = () => finish(options.signal?.reason ?? new DOMException('已取消混音', 'AbortError'));
      job.consumers.add(consumer); options.signal?.addEventListener('abort', abort, { once: true });
      void job.promise.then(result => finish(undefined, result), error => finish(error));
      if (options.signal?.aborted) abort();
      else if (job.progress) options.progress?.(job.progress.label, job.progress.done, job.progress.total);
    });
  }
}

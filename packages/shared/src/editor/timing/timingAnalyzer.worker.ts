import {
  analyzeTimingFromFeatures,
  createTimingFeatureExtractor,
  type ExtractedTimingFeatures,
  type TimingFeatureExtractor,
} from './timingAnalyzer';
import type { TimingWorkerInMessage, TimingWorkerOutMessage } from './timingAnalyzerTypes';

let activeRequestId = -1;
let extractor: TimingFeatureExtractor | undefined;
let cachedFeatures: ExtractedTimingFeatures | undefined;
let totalSamples = 0, received = 0, nextChunk = 0;

function post(msg: TimingWorkerOutMessage): void {
  self.postMessage(msg);
}

self.addEventListener('message', ({ data }: MessageEvent<TimingWorkerInMessage>) => {
  const { requestId, type } = data;
  if (requestId < activeRequestId) return;
  try {
    if (type === 'init') {
      activeRequestId = requestId;
      cachedFeatures = undefined;
      totalSamples = data.totalSamples;
      received = nextChunk = 0;
      extractor = createTimingFeatureExtractor(data.sampleRate, data.numberOfChannels, data.durationMs);
      return;
    }
    if (type === 'recompute') {
      activeRequestId = requestId;
      if (!cachedFeatures) throw new Error('No cached features for recompute');
    }
    if (requestId !== activeRequestId) return;
    if (type === 'cancel') {
      extractor = cachedFeatures = undefined;
      return;
    }
    if (type === 'chunk') {
      if (!extractor || data.chunkIndex !== nextChunk || data.startSample !== received ||
          received + data.channels[0].length > totalSamples) throw new Error('Unexpected PCM chunk');
      extractor.pushChunk(data.channels, data.startSample);
      received += data.channels[0].length;
      nextChunk++;
      post({ type: 'ack', requestId, chunkIndex: data.chunkIndex, progress: 0.85 * received / Math.max(1, totalSamples) });
      return;
    }
    if (type === 'finalize') {
      if (!extractor || received !== totalSamples) throw new Error('Incomplete PCM stream');
      cachedFeatures = extractor.finalize();
      extractor = undefined;
    }
    if (!cachedFeatures) throw new Error('No cached features');
    post({ type: 'progress', requestId, progress: 0.9, stage: '正在拟合节拍与诊断偏移…' });
    const result = analyzeTimingFromFeatures(cachedFeatures, data);
    post({ type: 'result', requestId, result });
  } catch (error) {
    extractor = cachedFeatures = undefined;
    post({ type: 'error', requestId, message: error instanceof Error ? error.message : String(error) });
  }
});

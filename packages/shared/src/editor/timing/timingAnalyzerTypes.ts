export type TimingAnalysisMode = 'auto' | 'known-bpm' | 'verify';

export type TimingSegmentKind = 'ok' | 'early' | 'late' | 'jitter' | 'section' | 'unknown';

export interface AnalyzerAudioBufferLike {
  readonly duration: number;
  readonly sampleRate: number;
  readonly numberOfChannels: number;
  getChannelData(channel: number): Float32Array;
}

export interface TimingDiagnosticSegment {
  startMs: number;
  endMs: number;
  kind: TimingSegmentKind;
  symbol: ' ' | '-' | '+' | '.' | '#' | '?';
  medianErrorMs: number;
  jitterMs: number;
  slopeMsPerBeat: number;
  beatCount: number;
  confidence: number;
}

export interface TimingBpmCandidate {
  bpm: number;
  score: number;
}

export interface TimingAnalysisResult {
  status: 'ok' | 'approximate' | 'insufficient';
  mode: TimingAnalysisMode;
  bpm: number | null;
  approximateBpm: number | null;
  confidence: number;
  phaseMs: number | null;
  firstReliableBeatMs: number | null;
  suggestedOffsetMs: number | null;
  estimatedEndDriftMs: number | null;
  durationMs: number;
  sampleRate: number;
  candidates?: TimingBpmCandidate[];
  segments: TimingDiagnosticSegment[];
  asciiTimeline: string;
  warnings: string[];
  reason?: string;
}

export interface TimingAnalyzerRunOptions {
  mode: TimingAnalysisMode;
  knownBpm?: number;
  knownOffsetMs?: number;
  audioOffsetMs?: number;
  onProgress?: (progress: number, stage: string) => void;
  signal?: AbortSignal;
}

export interface TimingAnalyzerFeatureSummary {
  sampleRate: number;
  durationMs: number;
  sessionToken: string;
}

export type TimingWorkerInMessage =
  | {
      type: 'init';
      requestId: number;
      sampleRate: number;
      numberOfChannels: number;
      durationMs: number;
      totalSamples: number;
    }
  | {
      type: 'chunk';
      requestId: number;
      chunkIndex: number;
      startSample: number;
      channels: Float32Array[];
    }
  | {
      type: 'finalize';
      requestId: number;
      mode: TimingAnalysisMode;
      knownBpm?: number;
      knownOffsetAudioMs?: number;
    }
  | {
      type: 'recompute';
      requestId: number;
      mode: TimingAnalysisMode;
      knownBpm?: number;
      knownOffsetAudioMs?: number;
    }
  | {
      type: 'cancel';
      requestId: number;
    };

export type TimingWorkerOutMessage =
  | { type: 'ack'; requestId: number; chunkIndex: number; progress: number }
  | { type: 'progress'; requestId: number; progress: number; stage: string }
  | { type: 'result'; requestId: number; result: TimingAnalysisResult }
  | { type: 'error'; requestId: number; message: string };

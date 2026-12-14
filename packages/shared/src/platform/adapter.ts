export interface Waveform {
  peaks: number[][];
  duration: number;
  normGain: number;
}

export interface PlatformAdapter {
  getAudioBlob(url: string): Promise<Blob>;
  getPeaks(url: string): Promise<(Waveform & { ts: number }) | undefined>;
  decodePeaks(blob: Blob): Promise<Waveform>;
  putPeaks(url: string, record: Waveform): Promise<void>;
  readAudioFormat(bytes: Uint8Array): Promise<{
    duration?: number;
    sampleRate?: number;
    numberOfChannels?: number;
  }>;
}

let current: PlatformAdapter | undefined;

export function registerPlatformAdapter(adapter: PlatformAdapter): void {
  current = adapter;
}

export function getPlatformAdapter(): PlatformAdapter {
  if (!current) throw new Error('Platform adapter has not been registered');
  return current;
}

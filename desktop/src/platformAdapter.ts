import { registerPlatformAdapter } from '@shared/platform/adapter';
import { getAudioBlob } from './lib/audioCache';
import { decodePeaks, getPeaks, putPeaks } from './lib/audio/peaksCache';

registerPlatformAdapter({
  getAudioBlob,
  getPeaks,
  putPeaks,
  decodePeaks,
  async readAudioFormat(bytes) {
    const { parseBuffer } = await import('music-metadata');
    return (await parseBuffer(bytes, undefined, { duration: true, skipCovers: true })).format;
  },
});

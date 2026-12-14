import { processOsz, type OszWorkerRequest } from './oszWorker';

self.addEventListener('message', async ({ data }: MessageEvent<OszWorkerRequest>) => {
  try {
    const result = await processOsz(data);
    const arrays = result instanceof Uint8Array ? [result] : 'entries' in result ? Object.values(result.entries)
      : [result.audio, result.background, ...result.embeddedSampleFiles, ...result.extraFiles, ...result.extraBackgrounds].flatMap(f => f ? [f.bytes] : []);
    const buffers = [...new Set(arrays.map(bytes => bytes.buffer as ArrayBuffer))];
    self.postMessage({ result }, { transfer: buffers });
  } catch (error) {
    self.postMessage({ error: error instanceof Error ? error.message : String(error) });
  }
});

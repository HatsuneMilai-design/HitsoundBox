import { DRUM_SOURCES, parseSampleOrigin, type DrumPackId } from './drumSources';
export interface DrumSample { file: string; label: string; category: string; mic: string; velocity: number | null; roundRobin: number | null; bytes: number; duration: number; frames: number; sampleRate: number; channels: number; bits: number; sha256: string }
export interface DrumCatalog { version: 1; packs: { id: DrumPackId; samples: DrumSample[] }[] }
let cache: DrumCatalog | null = null;
export async function loadDrumCatalog(signal: AbortSignal): Promise<DrumCatalog> {
  if (cache) return cache;
  const response = await fetch('/samples/drums/catalog.json', { signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]) });
  if (!response.ok) throw new Error(`鼓组目录读取失败（${response.status}）`);
  const data = await response.json() as DrumCatalog;
  if (data.version !== 1 || !Array.isArray(data.packs) || data.packs.length !== DRUM_SOURCES.length) throw new Error('鼓组目录格式错误');
  for (const source of DRUM_SOURCES) {
    const pack = data.packs.find(item => item.id === source.id);
    if (!pack || !Array.isArray(pack.samples) || pack.samples.length !== source.count) throw new Error('鼓组清单不完整');
    for (const sample of pack.samples) if (!parseSampleOrigin({ kind: 'drum', packId: pack.id, file: sample.file }) || typeof sample.label !== 'string' || typeof sample.category !== 'string' || typeof sample.mic !== 'string' || !Number.isFinite(sample.duration) || sample.duration < .005 || sample.duration > 30 || sample.bytes > 20 * 1024 * 1024) throw new Error('鼓组清单含不支持的样本');
  }
  cache = data; return data;
}
export const MIC_NAMES: Record<string, string> = { front_mic: '前方麦克风', kick_mic: '底鼓麦克风', snare_mic: '军鼓麦克风', oh_mic: '顶部麦克风', retro_mic: '复古麦克风', side_mic: '侧方麦克风', wndw_mic: '房间麦克风' };

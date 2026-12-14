import { INSTRUMENT_SOURCES, type InstrumentPackId } from './instrumentSources';
import { parseSampleOrigin } from './drumSources';
import type { DrumSample } from './drumCatalog';
export interface InstrumentSample extends Omit<DrumSample, 'mic'> { rootNote: number }
export interface InstrumentCatalog { version: 1; packs: { id: InstrumentPackId; samples: InstrumentSample[] }[] }
let cache: InstrumentCatalog | null = null;
export async function loadInstrumentCatalog(signal: AbortSignal): Promise<InstrumentCatalog> {
  if (cache) return cache;
  const response = await fetch('/samples/instruments/catalog.json', { signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]) });
  if (!response.ok) throw new Error(`乐器目录读取失败（${response.status}）`);
  const data = await response.json() as InstrumentCatalog;
  if (data.version !== 1 || !Array.isArray(data.packs) || data.packs.length !== INSTRUMENT_SOURCES.length) throw new Error('乐器目录格式错误');
  for (const source of INSTRUMENT_SOURCES) {
    const pack = data.packs.find(item => item.id === source.id);
    if (!pack || !Array.isArray(pack.samples) || pack.samples.length !== source.count) throw new Error('乐器清单不完整');
    for (const sample of pack.samples) if (!parseSampleOrigin({ kind: 'drum', packId: pack.id, file: sample.file, rootNote: sample.rootNote }) || !Number.isInteger(sample.rootNote) || typeof sample.label !== 'string' || typeof sample.category !== 'string' || !Number.isFinite(sample.duration) || sample.duration < .005 || sample.duration > 30 || !Number.isSafeInteger(sample.bytes) || sample.bytes < 1 || sample.bytes > 20 * 1024 * 1024) throw new Error('乐器清单含不支持的采样');
  }
  cache = data; return data;
}

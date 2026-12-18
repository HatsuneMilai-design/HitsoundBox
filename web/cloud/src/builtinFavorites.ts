import { MIC_NAMES, type DrumCatalog, type DrumSample } from '@shared/workshop/drumCatalog';
import { DRUM_SOURCES, type DrumPackId } from '@shared/workshop/drumSources';
import type { InstrumentCatalog, InstrumentSample } from '@shared/workshop/instrumentCatalog';
import { INSTRUMENT_SOURCES } from '@shared/workshop/instrumentSources';
import type { Env } from './env';

export type BuiltinFavoriteKind = 'drums' | 'instruments';

export interface BuiltinFavoriteMeta {
  targetId: string;
  kind: BuiltinFavoriteKind;
  path: string;
  filename: string;
  category: string;
  format: string;
  size: number;
  duration: number;
  sha256: string;
}

export const SITE_LIBRARY_NAME = '站内音效库';
const DRUM_LIBRARY_ROOT = '__drums__';
const DRUM_LIBRARY_NAME = '真实鼓组';
const DEFAULT_ORIGIN = 'https://hitsoundbox.internal';

const DRUM_PACK_NAMES: Record<DrumPackId, string> = {
  'black-pearl': '黑珍珠',
  'red-zeppelin': '红飞艇',
  gogodze: '复古闷鼓 II',
};

const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'] as const;

function formatMidiNoteName(midi: number): string {
  const pitch = NOTE_NAMES[((midi % 12) + 12) % 12];
  const octave = Math.floor(midi / 12) - 1;
  return `${pitch}${octave}`;
}

function translateInstrumentCategory(category: string): string {
  return category
    .replace(/^Black\s*·\s*/i, '黑吉他 · ')
    .replace(/^Green\s*·\s*/i, '绿吉他 · ')
    .replace(/hammer/gi, '击弦');
}

function formatInstrumentDisplayName(sample: InstrumentSample): string {
  const base = translateInstrumentCategory(sample.label).replace(/\s*·\s*/g, ' ');
  const note = formatMidiNoteName(sample.rootNote);
  const velocityPart = sample.velocity !== null ? ` 力度${sample.velocity}` : '';
  const rrPart = sample.roundRobin !== null ? ` 轮询${sample.roundRobin}` : '';
  return `${base} ${note}${velocityPart}${rrPart}.wav`;
}

function translateDrumLabel(label: string): string {
  return label
    .replace(/^JojoMayer-\d+-/, '')
    .replace(/^(?:Pearl|Ludwig|Sabian(?:AAX?|)?|Zildjian|Paiste|Wuhan)-(\d+)-/, '$1寸')
    .replace(/踩镲Swish/g, '踩镲扫击')
    .replace(/止音Crash/g, '止音吊镲')
    .replace(/ChinaCrash/g, '中国镲')
    .replace(/Crash/g, '吊镲')
    .replace(/RideBell/g, '叮叮镲帽')
    .replace(/RideShank/g, '叮叮镲身')
    .replace(/止音Ride/g, '止音叮叮镲')
    .replace(/Ride/g, '叮叮镲')
    .replace(/Splash/g, '水镲')
    .replace(/Maraca/g, '沙锤');
}

function formatDrumDisplayName(sample: DrumSample): string {
  const base = translateDrumLabel(sample.label);
  const micName = sample.mic ? (MIC_NAMES[sample.mic] ?? sample.mic) : '';
  const micPart = micName ? `（${micName}）` : '';
  const velocityPart = sample.velocity !== null ? ` 力度${sample.velocity}` : '';
  const rrPart = sample.roundRobin !== null ? ` 轮询${sample.roundRobin}` : '';
  return `${base}${micPart}${velocityPart}${rrPart}.wav`;
}

export function parseBuiltinFavoriteTarget(
  targetId: string,
): { kind: BuiltinFavoriteKind; path: string } | null {
  const match = /^(drums|instruments):(.+)$/.exec(targetId);
  if (!match) return null;
  const kind = match[1] as BuiltinFavoriteKind;
  const path = match[2];
  if (path.length < 1 || path.length > 500 || path.startsWith('/') || path.includes('\\')) {
    return null;
  }
  const parts = path.split('/');
  if (parts.length < 2 || parts.some((part) => !part || part === '.' || part === '..')) {
    return null;
  }
  return { kind, path };
}

function indexDrumCatalog(catalog: DrumCatalog): Map<string, BuiltinFavoriteMeta> {
  const map = new Map<string, BuiltinFavoriteMeta>();
  for (const source of DRUM_SOURCES) {
    const pack = catalog.packs.find((item) => item.id === source.id);
    if (!pack || !Array.isArray(pack.samples)) continue;
    const packName = DRUM_PACK_NAMES[source.id];
    for (const sample of pack.samples) {
      const path = `${pack.id}/${sample.file}`;
      const targetId = `drums:${path}`;
      map.set(targetId, {
        targetId,
        kind: 'drums',
        path,
        filename: formatDrumDisplayName(sample),
        category: `${DRUM_LIBRARY_ROOT}/${DRUM_LIBRARY_NAME}/${packName}/${sample.category}`,
        format: 'wav',
        size: sample.bytes,
        duration: sample.duration,
        sha256: sample.sha256,
      });
    }
  }
  return map;
}

function indexInstrumentCatalog(catalog: InstrumentCatalog): Map<string, BuiltinFavoriteMeta> {
  const map = new Map<string, BuiltinFavoriteMeta>();
  for (const source of INSTRUMENT_SOURCES) {
    const pack = catalog.packs.find((item) => item.id === source.id);
    if (!pack || !Array.isArray(pack.samples)) continue;
    const packName = source.name;
    for (const sample of pack.samples) {
      const path = `${pack.id}/${sample.file}`;
      const targetId = `instruments:${path}`;
      const catName = translateInstrumentCategory(sample.category);
      map.set(targetId, {
        targetId,
        kind: 'instruments',
        path,
        filename: formatInstrumentDisplayName(sample),
        category: `${DRUM_LIBRARY_ROOT}/${packName}/${catName}`,
        format: 'wav',
        size: sample.bytes,
        duration: sample.duration,
        sha256: sample.sha256,
      });
    }
  }
  return map;
}

const catalogCache: Partial<Record<BuiltinFavoriteKind, Map<string, BuiltinFavoriteMeta>>> = {};
const catalogInFlight: Partial<Record<BuiltinFavoriteKind, Promise<Map<string, BuiltinFavoriteMeta> | null>>> = {};

export function resetBuiltinFavoritesCacheForTest(): void {
  delete catalogCache.drums;
  delete catalogCache.instruments;
  delete catalogInFlight.drums;
  delete catalogInFlight.instruments;
}

function isValidDrumCatalog(raw: unknown): raw is DrumCatalog {
  if (!raw || typeof raw !== 'object') return false;
  const data = raw as { version?: unknown; packs?: unknown };
  if (data.version !== 1 || !Array.isArray(data.packs)) return false;
  return DRUM_SOURCES.every((source) => {
    const pack = (data.packs as Array<{ id?: unknown; samples?: unknown }>).find((item) => item?.id === source.id);
    return Boolean(pack && Array.isArray(pack.samples) && pack.samples.length === source.count);
  });
}

function isValidInstrumentCatalog(raw: unknown): raw is InstrumentCatalog {
  if (!raw || typeof raw !== 'object') return false;
  const data = raw as { version?: unknown; packs?: unknown };
  if (data.version !== 1 || !Array.isArray(data.packs)) return false;
  return INSTRUMENT_SOURCES.every((source) => {
    const pack = (data.packs as Array<{ id?: unknown; samples?: unknown }>).find((item) => item?.id === source.id);
    return Boolean(pack && Array.isArray(pack.samples) && pack.samples.length === source.count);
  });
}

async function loadBuiltinCatalog(
  env: Env,
  kind: BuiltinFavoriteKind,
  origin = DEFAULT_ORIGIN,
): Promise<Map<string, BuiltinFavoriteMeta> | null> {
  const cached = catalogCache[kind];
  if (cached) return cached;
  if (!env.ASSETS?.fetch) return null;
  const existingLoad = catalogInFlight[kind];
  if (existingLoad) return existingLoad;

  const assetUrl = new URL(`/samples/${kind}/catalog.json`, origin || DEFAULT_ORIGIN).toString();
  const promise = (async (): Promise<Map<string, BuiltinFavoriteMeta> | null> => {
    try {
      const response = await env.ASSETS.fetch(new Request(assetUrl));
      if (!response.ok) return null;
      const raw = (await response.json()) as unknown;
      let indexed: Map<string, BuiltinFavoriteMeta>;
      if (kind === 'drums') {
        if (!isValidDrumCatalog(raw)) return null;
        indexed = indexDrumCatalog(raw);
      } else {
        if (!isValidInstrumentCatalog(raw)) return null;
        indexed = indexInstrumentCatalog(raw);
      }
      catalogCache[kind] = indexed;
      return indexed;
    } catch {
      return null;
    }
  })();
  catalogInFlight[kind] = promise;
  try {
    return await promise;
  } finally {
    if (catalogInFlight[kind] === promise) delete catalogInFlight[kind];
  }
}

export async function lookupBuiltinFavorite(
  env: Env,
  targetId: string,
  origin = DEFAULT_ORIGIN,
): Promise<BuiltinFavoriteMeta | null> {
  const parsed = parseBuiltinFavoriteTarget(targetId);
  if (!parsed) return null;
  const catalog = await loadBuiltinCatalog(env, parsed.kind, origin);
  return catalog?.get(`${parsed.kind}:${parsed.path}`) ?? null;
}

export async function resolveBuiltinFavorites(
  env: Env,
  targetIds: readonly string[],
  origin = DEFAULT_ORIGIN,
): Promise<Map<string, BuiltinFavoriteMeta>> {
  const result = new Map<string, BuiltinFavoriteMeta>();
  let needDrums = false;
  let needInstruments = false;
  const parsedTargets: Array<{ targetId: string; kind: BuiltinFavoriteKind; canonical: string }> = [];

  for (const targetId of targetIds) {
    const parsed = parseBuiltinFavoriteTarget(targetId);
    if (!parsed) continue;
    if (parsed.kind === 'drums') needDrums = true;
    else needInstruments = true;
    parsedTargets.push({ targetId, kind: parsed.kind, canonical: `${parsed.kind}:${parsed.path}` });
  }

  const [drums, instruments] = await Promise.all([
    needDrums ? loadBuiltinCatalog(env, 'drums', origin) : Promise.resolve(null),
    needInstruments ? loadBuiltinCatalog(env, 'instruments', origin) : Promise.resolve(null),
  ]);

  for (const item of parsedTargets) {
    const catalog = item.kind === 'drums' ? drums : instruments;
    const meta = catalog?.get(item.canonical);
    if (meta) result.set(item.targetId, meta);
  }
  return result;
}

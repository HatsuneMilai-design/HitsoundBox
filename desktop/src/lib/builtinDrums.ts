import { useCallback, useEffect, useState } from 'react';
import { loadDrumCatalog, MIC_NAMES, type DrumCatalog, type DrumSample } from '@/workshop/drumCatalog';
import { DRUM_SOURCES, type DrumPackId } from '@/workshop/drumSources';
import { loadInstrumentCatalog, type InstrumentCatalog, type InstrumentSample } from '@/workshop/instrumentCatalog';
import { INSTRUMENT_SOURCES } from '@/workshop/instrumentSources';
import type { SoundEntry, TreeNode } from '@/types';

export const DRUM_LIBRARY_ROOT = '__drums__';
export const SITE_LIBRARY_NAME = '站内音效库';
export const DRUM_LIBRARY_NAME = '真实鼓组';
export const DRUM_LIBRARY_BASE_URL = '/samples/drums';
export const INSTRUMENT_LIBRARY_BASE_URL = '/samples/instruments';
export const DRUM_CATEGORY_ORDER = ['底鼓', '军鼓', '通鼓', '踩镲', '镲片', '打击乐'] as const;
export const DRUM_PACK_NAMES: Record<DrumPackId, string> = {
  'black-pearl': '黑珍珠',
  'red-zeppelin': '红飞艇',
  gogodze: '复古闷鼓 II',
};
export const DRUM_LIBRARY_TOTAL_COUNT = DRUM_SOURCES.reduce((sum, s) => sum + s.count, 0);
export const INSTRUMENT_LIBRARY_TOTAL_COUNT = INSTRUMENT_SOURCES.reduce((sum, s) => sum + s.count, 0);
export const SITE_LIBRARY_TOTAL_COUNT = DRUM_LIBRARY_TOTAL_COUNT + INSTRUMENT_LIBRARY_TOTAL_COUNT;

const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'] as const;

export function formatMidiNoteName(midi: number): string {
  const pitch = NOTE_NAMES[((midi % 12) + 12) % 12];
  const octave = Math.floor(midi / 12) - 1;
  return `${pitch}${octave}`;
}

export function translateInstrumentCategory(category: string): string {
  return category
    .replace(/^Black\s*·\s*/i, '黑吉他 · ')
    .replace(/^Green\s*·\s*/i, '绿吉他 · ')
    .replace(/hammer/gi, '击弦');
}

export function formatInstrumentDisplayName(sample: InstrumentSample): string {
  const base = translateInstrumentCategory(sample.label).replace(/\s*·\s*/g, ' ');
  const note = formatMidiNoteName(sample.rootNote);
  const velocityPart = sample.velocity !== null ? ` 力度${sample.velocity}` : '';
  const rrPart = sample.roundRobin !== null ? ` 轮询${sample.roundRobin}` : '';
  return `${base} ${note}${velocityPart}${rrPart}.wav`;
}

export interface BuiltinDrumsLibrary {
  sounds: SoundEntry[];
  tree: TreeNode;
}

export function translateDrumLabel(label: string): string {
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

export function formatDrumDisplayName(sample: DrumSample): string {
  const base = translateDrumLabel(sample.label);
  const micName = sample.mic ? (MIC_NAMES[sample.mic] ?? sample.mic) : '';
  const micPart = micName ? `（${micName}）` : '';
  const velocityPart = sample.velocity !== null ? ` 力度${sample.velocity}` : '';
  const rrPart = sample.roundRobin !== null ? ` 轮询${sample.roundRobin}` : '';
  return `${base}${micPart}${velocityPart}${rrPart}.wav`;
}

export function buildBuiltinDrumsLibrary(
  catalog: DrumCatalog,
  instrumentCatalog?: InstrumentCatalog | null,
): BuiltinDrumsLibrary {
  const sounds: SoundEntry[] = [];
  const packNodes: TreeNode[] = [];
  let drumCount = 0;

  for (const source of DRUM_SOURCES) {
    const pack = catalog.packs.find((item) => item.id === source.id);
    if (!pack) continue;
    const packName = DRUM_PACK_NAMES[source.id];
    const byCategory = new Map<string, SoundEntry[]>();

    for (const sample of pack.samples) {
      const category = `${DRUM_LIBRARY_ROOT}/${DRUM_LIBRARY_NAME}/${packName}/${sample.category}`;
      const entry: SoundEntry = {
        name: formatDrumDisplayName(sample),
        path: `${pack.id}/${sample.file}`,
        category,
        format: 'wav',
        size: sample.bytes,
        duration: sample.duration,
        baseUrl: DRUM_LIBRARY_BASE_URL,
        sha256: sample.sha256,
      };
      sounds.push(entry);
      drumCount++;
      const bucket = byCategory.get(sample.category);
      if (bucket) bucket.push(entry);
      else byCategory.set(sample.category, [entry]);
    }

    const orderedCategories = [
      ...DRUM_CATEGORY_ORDER.filter((cat) => byCategory.has(cat)),
      ...[...byCategory.keys()].filter(
        (cat) => !(DRUM_CATEGORY_ORDER as readonly string[]).includes(cat),
      ),
    ];
    const categoryNodes: TreeNode[] = orderedCategories.map((cat) => {
      const list = byCategory.get(cat)!;
      return {
        name: cat,
        path: `${DRUM_LIBRARY_ROOT}/${DRUM_LIBRARY_NAME}/${packName}/${cat}`,
        count: list.length,
        files: list.length,
        children: [],
      };
    });

    packNodes.push({
      name: packName,
      path: `${DRUM_LIBRARY_ROOT}/${DRUM_LIBRARY_NAME}/${packName}`,
      count: pack.samples.length,
      files: 0,
      children: categoryNodes,
    });
  }

  const drumsGroupNode: TreeNode = {
    name: DRUM_LIBRARY_NAME,
    path: `${DRUM_LIBRARY_ROOT}/${DRUM_LIBRARY_NAME}`,
    count: drumCount,
    files: 0,
    children: packNodes,
  };

  const rootChildren: TreeNode[] = [drumsGroupNode];

  if (instrumentCatalog) {
    for (const source of INSTRUMENT_SOURCES) {
      const pack = instrumentCatalog.packs.find((item) => item.id === source.id);
      if (!pack) continue;
      const packName = source.name;
      const byCategory = new Map<string, SoundEntry[]>();

      for (const sample of pack.samples) {
        const catName = translateInstrumentCategory(sample.category);
        const category = `${DRUM_LIBRARY_ROOT}/${packName}/${catName}`;
        const entry: SoundEntry = {
          name: formatInstrumentDisplayName(sample),
          path: `${pack.id}/${sample.file}`,
          category,
          format: 'wav',
          size: sample.bytes,
          duration: sample.duration,
          baseUrl: INSTRUMENT_LIBRARY_BASE_URL,
          sha256: sample.sha256,
          rootNote: sample.rootNote,
        };
        sounds.push(entry);
        const bucket = byCategory.get(catName);
        if (bucket) bucket.push(entry);
        else byCategory.set(catName, [entry]);
      }

      const categoryNodes: TreeNode[] = [...byCategory.entries()].map(([catName, list]) => ({
        name: catName,
        path: `${DRUM_LIBRARY_ROOT}/${packName}/${catName}`,
        count: list.length,
        files: list.length,
        children: [],
      }));

      rootChildren.push({
        name: packName,
        path: `${DRUM_LIBRARY_ROOT}/${packName}`,
        count: pack.samples.length,
        files: 0,
        children: categoryNodes,
      });
    }
  }

  const tree: TreeNode = {
    name: SITE_LIBRARY_NAME,
    path: DRUM_LIBRARY_ROOT,
    count: sounds.length,
    files: 0,
    children: rootChildren,
  };

  return { sounds, tree };
}

let cachedLibrary: BuiltinDrumsLibrary | null = null;
interface LibraryRequest {
  controller: AbortController;
  promise: Promise<BuiltinDrumsLibrary>;
  waiters: number;
}
let inFlightLibrary: LibraryRequest | null = null;

export function getCachedBuiltinDrums(): BuiltinDrumsLibrary | null {
  return cachedLibrary;
}

/** 客户端启动时预热站内内置音效目录清单（音频本体已打包在本地，仅预读索引，失败静默忽略以便展开时重试）。 */
export function preloadBuiltinDrumsLibrary(): void {
  if (cachedLibrary || inFlightLibrary) return;
  const controller = new AbortController();
  void loadBuiltinDrumsLibrary(controller.signal).catch(() => {});
}

export async function loadBuiltinDrumsLibrary(signal: AbortSignal): Promise<BuiltinDrumsLibrary> {
  signal.throwIfAborted();
  if (cachedLibrary) return cachedLibrary;
  if (!inFlightLibrary) {
    const controller = new AbortController();
    const promise = Promise.all([
      loadDrumCatalog(controller.signal),
      loadInstrumentCatalog(controller.signal),
    ]).then(([drums, instruments]) => {
      controller.signal.throwIfAborted();
      cachedLibrary = buildBuiltinDrumsLibrary(drums, instruments);
      return cachedLibrary;
    }).finally(() => {
      if (inFlightLibrary?.controller === controller) inFlightLibrary = null;
    });
    inFlightLibrary = { controller, promise, waiters: 0 };
  }
  const request = inFlightLibrary;
  request.waiters++;
  return new Promise<BuiltinDrumsLibrary>((resolve, reject) => {
    const abort = () => {
      reject(signal.reason);
      if (--request.waiters === 0 && inFlightLibrary === request) {
        inFlightLibrary = null;
        request.controller.abort();
      }
    };
    signal.addEventListener('abort', abort, { once: true });
    request.promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
  });
}

export function useBuiltinDrums(enabled: boolean) {
  const [library, setLibrary] = useState<BuiltinDrumsLibrary | null>(() => cachedLibrary);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  const reload = useCallback(() => {
    setError(null);
    setAttempt((n) => n + 1);
  }, []);

  useEffect(() => {
    if (!enabled || library) return;
    const controller = new AbortController();
    let active = true;
    void loadBuiltinDrumsLibrary(controller.signal)
      .then((built) => {
        if (!active) return;
        setError(null);
        setLibrary(built);
      })
      .catch((err: unknown) => {
        if (!active || controller.signal.aborted) return;
        setError(err instanceof Error ? err.message : '站内音效加载失败');
      });
    return () => {
      active = false;
      controller.abort();
    };
  }, [enabled, library, attempt]);

  return {
    tree: library?.tree ?? null,
    sounds: library?.sounds ?? [],
    loaded: library !== null,
    loading: Boolean(enabled && !library && error === null),
    error,
    reload,
  };
}

// 协同直播官网镜像加载器（已上传 osu! 官网的谱面直接由观众从 Sayo / 直连（osu.direct）拉取并解包，
// 无需主播从本地慢速上传音频、背景与原包自定义音效）。

import { strFromU8 } from 'fflate';
import {
  downloadBeatmapArchive,
  type BeatmapDownloadProgress,
} from '../../lib/beatmapDownload';
import { prepareSwitchTarget, type StoredDifficulty } from '../beatmap/difficultySet';
import type { EditorBeatmapData } from '../beatmap/types';
import { baseName, sampleArchivePath } from '../import/fileNames';
import { parseOsu } from '../import/osuParser';
import { classifyOszFiles, type OszArchive } from '../import/oszImport';
import { unpackOsz } from '../oszArchive';
import type { LiveMapSnapshot } from './protocol';

const PROBE_TIMEOUT_MS = 4_000;
const PROBE_CACHE_OK_TTL_MS = 5 * 60 * 1000;
const PROBE_CACHE_FAIL_TTL_MS = 30_000;
const PROBE_CACHE_MAX = 64;

interface ProbeCacheEntry {
  available: boolean;
  expiresAt: number;
}

const probeCache = new Map<number, ProbeCacheEntry>();

export function clearMirrorProbeCache(): void {
  probeCache.clear();
}

function isValidSetId(setId: unknown): setId is number {
  return typeof setId === 'number' && Number.isSafeInteger(setId) && setId > 0 && setId <= 2_147_483_647;
}

export function mimeTypeForMediaName(filename: string): string {
  const lower = filename.toLowerCase();
  if (lower.endsWith('.mp3')) return 'audio/mpeg';
  if (lower.endsWith('.ogg')) return 'audio/ogg';
  if (lower.endsWith('.wav')) return 'audio/wav';
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg';
  if (lower.endsWith('.png')) return 'image/png';
  if (lower.endsWith('.webp')) return 'image/webp';
  return 'application/octet-stream';
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const out = new Uint8Array(bytes.byteLength);
  out.set(bytes);
  return out.buffer;
}

function toBlob(bytes: Uint8Array, filename: string): Blob {
  return new Blob([toArrayBuffer(bytes)], { type: mimeTypeForMediaName(filename) });
}

/**
 * 轻量探测指定 beatmapSetId 是否存在于公开镜像（Sayo / osu.direct）。
 * 仅在主播打开本地谱面（未经 BeatmapLinkInput 下载）且 .osu 含 BeatmapSetID > 0 时调用一次并缓存。
 */
export async function probeMirrorBeatmapSet(
  setId: number,
  signal?: AbortSignal,
  fetcher: typeof fetch = fetch,
): Promise<boolean> {
  if (signal?.aborted || !isValidSetId(setId)) return false;
  const now = Date.now();
  const cached = probeCache.get(setId);
  if (cached && cached.expiresAt > now) return cached.available;

  const remember = (available: boolean): boolean => {
    if (probeCache.size >= PROBE_CACHE_MAX) {
      const oldest = probeCache.keys().next().value;
      if (oldest !== undefined) probeCache.delete(oldest);
    }
    probeCache.set(setId, {
      available,
      expiresAt: Date.now() + (available ? PROBE_CACHE_OK_TTL_MS : PROBE_CACHE_FAIL_TTL_MS),
    });
    return available;
  };

  const probes: Array<{ url: string; method: 'GET' | 'HEAD'; match?: (payload: Record<string, unknown>) => boolean }> = [
    { url: `https://api.sayobot.cn/v2/beatmapinfo?K=${setId}&T=0`, method: 'GET',
      match: (payload) => payload.status === 0 && (payload.data as { sid?: unknown } | null)?.sid === setId },
    { url: `https://osu.direct/api/d/${setId}?noVideo=1`, method: 'HEAD' },
  ];
  let allNotFound = true;
  for (const probe of probes) {
    if (signal?.aborted) return false;
    const controller = new AbortController();
    const onAbort = () => controller.abort();
    signal?.addEventListener('abort', onAbort, { once: true });
    const timer = setTimeout(onAbort, PROBE_TIMEOUT_MS);
    try {
      const response = await fetcher(probe.url, {
        method: probe.method, credentials: 'omit', cache: 'no-store', signal: controller.signal,
      });
      if (response.ok && (!probe.match || probe.match(await response.json()))) {
        if (!controller.signal.aborted) return remember(true);
      }
      if (response.status !== 404 && response.status !== 410) allNotFound = false;
    } catch {
      allNotFound = false;
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    }
  }
  return !signal?.aborted && allNotFound ? remember(false) : false;
}

export async function downloadAndUnpackMirrorBeatmap(
  setId: number,
  options: {
    signal?: AbortSignal;
    onProgress?: (progress: BeatmapDownloadProgress) => void;
    fetcher?: typeof fetch;
  } = {},
): Promise<OszArchive> {
  if (!isValidSetId(setId)) throw new Error('无效的官网谱面集 ID');
  const downloaded = await downloadBeatmapArchive(
    { url: `https://osu.ppy.sh/beatmapsets/${setId}`, setId, beatmapId: null },
    options,
  );
  options.signal?.throwIfAborted();
  const bytes = new Uint8Array(await downloaded.blob.arrayBuffer());
  options.signal?.throwIfAborted();
  return unpackOsz(bytes, options.signal);
}

export function findMirrorBackgroundBlob(
  archive: OszArchive,
  backgroundFilename: string | undefined,
): Blob | null {
  const wanted = backgroundFilename?.trim().toLowerCase();
  if (!wanted) return null;
  const names = Object.keys(archive.entries);
  const exact = names.find((n) => n.toLowerCase() === wanted);
  const hit = exact ?? names.filter((n) => baseName(n).toLowerCase() === baseName(wanted)).sort()[0];
  if (!hit) return null;
  const bytes = archive.entries[hit];
  return bytes ? toBlob(bytes, hit) : null;
}

export interface MirrorExtractedSnapshotAssets {
  audio: { filename: string; buffer: ArrayBuffer } | null;
  background: { filename: string; blob: Blob } | null;
  embeddedSamples: Array<{ filename: string; blob: Blob }>;
  difficultyEntryById: Map<string, string>;
  availableDifficultyIds: string[];
  /** 谱面 sampleFiles 引用了 embedded 文件，但镜像原包里没有（主播本地额外加的自定义音效）。 */
  missingEmbeddedFilenames: string[];
}

/** 从已解包的镜像 .osz 中提取当前直播快照对应的音频、背景、自定义音效与其余难度映射。 */
export function extractMirrorSnapshotAssets(
  archive: OszArchive,
  snapshot: LiveMapSnapshot,
): MirrorExtractedSnapshotAssets {
  const classified = classifyOszFiles(archive, {
    audioFilename: snapshot.beatmap.general.audioFilename,
    backgroundFilename: snapshot.beatmap.events.background,
  });

  const audio = classified.audio
    ? { filename: classified.audio.entryName, buffer: toArrayBuffer(classified.audio.bytes) }
    : null;
  const background = classified.background
    ? { filename: classified.background.entryName, blob: toBlob(classified.background.bytes, classified.background.entryName) }
    : null;

  const embeddedSamples: Array<{ filename: string; blob: Blob }> = [];
  const availableSampleLower = new Set<string>();
  for (const s of classified.samples) {
    const filename = sampleArchivePath(s.entryName);
    const lower = filename.toLowerCase();
    if (availableSampleLower.has(lower)) continue;
    availableSampleLower.add(lower);
    embeddedSamples.push({ filename, blob: toBlob(s.bytes, filename) });
  }

  // 检查主播快照里引用的 embedded 音效（含 composite 复合层）是否在镜像包中缺失（例如主播本地新拖入的自定义音效）
  const missingEmbeddedFilenames: string[] = [];
  const missingSeen = new Set<string>();
  const checkEmbeddedFilename = (filename: string) => {
    const lower = filename.toLowerCase();
    if (!availableSampleLower.has(lower) && !missingSeen.has(lower)) {
      missingSeen.add(lower);
      missingEmbeddedFilenames.push(filename);
    }
  };
  for (const source of Object.values(snapshot.beatmap.sampleFiles ?? {})) {
    if (source.kind === 'embedded') {
      checkEmbeddedFilename(source.filename);
    } else if (source.kind === 'composite') {
      for (const layer of source.layers) {
        if (layer.kind === 'embedded') {
          checkEmbeddedFilename(layer.filename);
        }
      }
    }
  }

  // 匹配谱面集其余 osu!standard 难度在镜像 .osz 中的条目名
  const difficultyEntryById = new Map<string, string>();
  const selectableDiffs = archive.difficulties.filter((d) => d.selectable);
  for (const entry of snapshot.difficultySet?.entries ?? []) {
    if (entry.id === snapshot.difficultySet?.currentId || entry.mode !== 0) continue;
    const wantedFile = entry.filename.trim().toLowerCase();
    const wantedBase = wantedFile ? baseName(wantedFile) : '';
    const wantedVer = entry.version.trim().toLowerCase();
    const matched =
      (wantedFile
        ? selectableDiffs.find((d) => d.entryName.toLowerCase() === wantedFile)
        : undefined) ??
      (wantedBase
        ? selectableDiffs.find((d) => baseName(d.entryName).toLowerCase() === wantedBase)
        : undefined) ??
      (wantedVer
        ? selectableDiffs.find((d) => d.version.trim().toLowerCase() === wantedVer)
        : undefined);
    if (matched) {
      difficultyEntryById.set(entry.id, matched.entryName);
    }
  }

  return {
    audio,
    background,
    embeddedSamples,
    difficultyEntryById,
    availableDifficultyIds: [...difficultyEntryById.keys()].sort(),
    missingEmbeddedFilenames,
  };
}

/** 按需从本地缓存的镜像 .osz 解析单个兄弟难度（零网络请求）。 */
export function loadDifficultyFromMirrorArchive(
  archive: OszArchive,
  entryName: string,
  hostBeatmap: EditorBeatmapData,
): { stored: Extract<StoredDifficulty, { kind: 'beatmap' }>; backgroundBlob: Blob | null } {
  const raw = archive.entries[entryName];
  if (!raw) throw new Error('镜像谱面包中找不到该难度');
  const parsed = parseOsu(strFromU8(raw));
  const beatmap = prepareSwitchTarget(parsed.data, hostBeatmap);
  const backgroundBlob = findMirrorBackgroundBlob(archive, beatmap.events.background);
  return {
    stored: {
      kind: 'beatmap',
      beatmap,
      formatVersion: parsed.formatVersion,
      sampleMap: {},
    },
    backgroundBlob,
  };
}

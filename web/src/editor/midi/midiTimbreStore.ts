import { drumSampleUrl } from '@/workshop/drumSources';
import { loadInstrumentCatalog } from '@/workshop/instrumentCatalog';
import {
  MIDI_TIMBRE_CATALOG,
  createInitialTimbreStates,
  curatePackSamples,
  getMidiTimbreCatalogItem,
  type MidiTimbreDownloadState,
  type MidiTimbreManifest,
  type TimbreSample,
} from './midiTimbres';
import type { BuiltinMidiTimbreId } from './midiTrack';

const WEB_TIMBRE_CACHE_NAME = 'hsb-midi-timbres-v1';
const memoryCacheFallback = new Map<string, Blob>();
const activeBlobUrls = new Map<BuiltinMidiTimbreId, string[]>();
const loadInflight = new Map<BuiltinMidiTimbreId, Promise<readonly TimbreSample[]>>();
const packMutationEpoch = new Map<BuiltinMidiTimbreId, number>();
const packWriteQueue = new Map<BuiltinMidiTimbreId, Promise<void>>();
const activeDownloadControllers = new Map<BuiltinMidiTimbreId, AbortController>();

function serializePackWrite<T>(id: BuiltinMidiTimbreId, task: () => Promise<T>): Promise<T> {
  const prev = packWriteQueue.get(id) ?? Promise.resolve();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const tail = prev.then(() => gate);
  packWriteQueue.set(id, tail);
  return prev
    .then(task)
    .finally(() => {
      release();
      if (packWriteQueue.get(id) === tail) {
        packWriteQueue.delete(id);
      }
    });
}

function packCachePrefix(id: BuiltinMidiTimbreId): string {
  return `/__midi_timbre_cache__/${id}/`;
}

function manifestCacheKey(id: BuiltinMidiTimbreId): string {
  return `${packCachePrefix(id)}manifest.json`;
}

function sampleCacheKey(id: BuiltinMidiTimbreId, file: string): string {
  const encoded = file.split('/').map(encodeURIComponent).join('/');
  return `${packCachePrefix(id)}${encoded}`;
}

function bumpPackEpoch(id: BuiltinMidiTimbreId): number {
  const next = (packMutationEpoch.get(id) ?? 0) + 1;
  packMutationEpoch.set(id, next);
  return next;
}

async function sha256Hex(bytes: ArrayBuffer): Promise<string> {
  if (typeof crypto === 'undefined' || !crypto.subtle) {
    throw new Error('当前环境缺少 SHA-256 校验能力');
  }
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

function isValidSha256Hex(value: string | undefined): value is string {
  return typeof value === 'string' && /^[0-9a-f]{64}$/i.test(value);
}

async function clearPackCache(id: BuiltinMidiTimbreId, cache: Cache | null): Promise<void> {
  const prefix = packCachePrefix(id);
  for (const key of [...memoryCacheFallback.keys()]) {
    if (key.startsWith(prefix)) {
      memoryCacheFallback.delete(key);
    }
  }
  if (!cache) return;
  try {
    const requests = await cache.keys();
    for (const req of requests) {
      let pathname = '';
      try {
        pathname = new URL(req.url, 'http://localhost').pathname;
      } catch {
        pathname = req.url;
      }
      if (pathname.startsWith(prefix)) {
        await cache.delete(req);
      }
    }
  } catch {
    // Fallback to deleting known manifest key if cache.keys() is unsupported.
    await cache.delete(manifestCacheKey(id)).catch(() => {});
  }
}

function revokeBlobUrls(id: BuiltinMidiTimbreId): void {
  const list = activeBlobUrls.get(id);
  if (!list) return;
  for (const url of list) {
    try {
      URL.revokeObjectURL(url);
    } catch {
      // Ignore revoke errors
    }
  }
  activeBlobUrls.delete(id);
}

/** 离页或卸载编辑器时显式释放已创建的音色 Blob URL，防止内存滞留。 */
export function releaseMidiTimbreBlobUrls(id?: BuiltinMidiTimbreId): void {
  if (id) {
    bumpPackEpoch(id);
    loadInflight.delete(id);
    revokeBlobUrls(id);
    return;
  }
  const ids = new Set<BuiltinMidiTimbreId>([
    ...activeBlobUrls.keys(),
    ...loadInflight.keys(),
  ]);
  for (const packId of ids) {
    bumpPackEpoch(packId);
    loadInflight.delete(packId);
    revokeBlobUrls(packId);
  }
}

async function openTimbreCache(): Promise<Cache | null> {
  if (typeof caches === 'undefined') return null;
  try {
    return await caches.open(WEB_TIMBRE_CACHE_NAME);
  } catch {
    return null;
  }
}

async function readManifestFromCache(id: BuiltinMidiTimbreId): Promise<MidiTimbreManifest | null> {
  const key = manifestCacheKey(id);
  const cache = await openTimbreCache();
  let text: string | null = null;
  if (cache) {
    const res = await cache.match(key);
    if (res && res.ok) text = await res.text();
  } else {
    const blob = memoryCacheFallback.get(key);
    if (blob) text = await blob.text();
  }
  if (!text) return null;
  try {
    const parsed = JSON.parse(text) as MidiTimbreManifest;
    if (parsed && parsed.id === id && Array.isArray(parsed.samples) && parsed.samples.length > 0) {
      return parsed;
    }
  } catch {
    // Ignore corrupt manifest JSON
  }
  return null;
}

async function hasCachedSample(id: BuiltinMidiTimbreId, file: string): Promise<boolean> {
  const key = sampleCacheKey(id, file);
  const cache = await openTimbreCache();
  if (cache) {
    return (await cache.match(key)) !== undefined;
  }
  return memoryCacheFallback.has(key);
}

export async function getMidiTimbreStates(): Promise<Record<BuiltinMidiTimbreId, MidiTimbreDownloadState>> {
  const states = createInitialTimbreStates();
  for (const item of MIDI_TIMBRE_CATALOG) {
    if (item.builtIn) continue;
    const manifest = await readManifestFromCache(item.id);
    if (!manifest) continue;
    let complete = true;
    let totalBytes = 0;
    for (const s of manifest.samples) {
      if (!(await hasCachedSample(item.id, s.file))) {
        complete = false;
        break;
      }
      totalBytes += s.bytes;
    }
    if (complete) {
      states[item.id] = {
        ...states[item.id],
        installed: true,
        progress: 1,
        fileCount: manifest.samples.length,
        totalBytes,
      };
    }
  }
  return states;
}

export async function downloadMidiTimbrePack(
  id: BuiltinMidiTimbreId,
  onProgress?: (progress: number) => void,
): Promise<MidiTimbreDownloadState> {
  const info = getMidiTimbreCatalogItem(id);
  const packId = info.packId;
  if (info.builtIn || !packId) {
    throw new Error('内置基础钢琴无需下载');
  }

  return serializePackWrite(id, async () => {
    const controller = new AbortController();
    activeDownloadControllers.set(id, controller);
    let cache: Cache | null = null;
    let totalBytes = 0;
    const manifestSamples: MidiTimbreManifest['samples'] = [];
    let cacheMutated = false;

    try {
      const catalog = await loadInstrumentCatalog(controller.signal);
      const pack = catalog.packs.find((p) => p.id === packId);
      if (!pack) {
        throw new Error(`找不到音色数据源（${packId}）`);
      }
      const curated = curatePackSamples(packId, pack.samples);
      if (curated.length === 0) {
        throw new Error(`音色数据源为空（${info.name}）`);
      }

      cache = await openTimbreCache();
      onProgress?.(0);

      let completed = 0;
      const downloaded: { key: string; blob: Blob }[] = [];

      for (const sample of curated) {
        if (controller.signal.aborted) {
          throw new DOMException('音色下载已取消', 'AbortError');
        }
        const url = drumSampleUrl({ kind: 'drum', packId, file: sample.file });
        const res = await fetch(url, { signal: controller.signal });
        if (!res.ok) {
          throw new Error(`下载音色采样失败：${sample.file}（${res.status}）`);
        }
        const ab = await res.arrayBuffer();
        if (controller.signal.aborted) {
          throw new DOMException('音色下载已取消', 'AbortError');
        }
        if (isValidSha256Hex(sample.sha256)) {
          const actualSha = await sha256Hex(ab);
          if (actualSha.toLowerCase() !== sample.sha256.toLowerCase()) {
            throw new Error(`音色采样校验失败：${sample.file}`);
          }
        }
        const contentType = res.headers.get('Content-Type') || 'audio/wav';
        const blob = new Blob([ab], { type: contentType });
        downloaded.push({ key: sampleCacheKey(id, sample.file), blob });
        totalBytes += blob.size;
        manifestSamples.push({
          file: sample.file,
          rootNote: sample.rootNote,
          layer: 'single',
          bytes: blob.size,
          sha256: sample.sha256,
        });
        completed += 1;
        onProgress?.(completed / curated.length);
      }

      if (controller.signal.aborted) {
        throw new DOMException('音色下载已取消', 'AbortError');
      }

      bumpPackEpoch(id);
      loadInflight.delete(id);
      cacheMutated = true;
      await clearPackCache(id, cache);

      for (const item of downloaded) {
        if (cache) {
          await cache.put(
            item.key,
            new Response(item.blob, {
              headers: { 'Content-Type': item.blob.type || 'audio/wav' },
            }),
          );
        } else {
          memoryCacheFallback.set(item.key, item.blob);
        }
      }

      const manifest: MidiTimbreManifest = {
        version: 1,
        id,
        license: 'CC0-1.0',
        samples: manifestSamples,
      };
      const mKey = manifestCacheKey(id);
      const mText = JSON.stringify(manifest);
      if (cache) {
        await cache.put(
          mKey,
          new Response(mText, { headers: { 'Content-Type': 'application/json; charset=utf-8' } }),
        );
      } else {
        memoryCacheFallback.set(mKey, new Blob([mText], { type: 'application/json' }));
      }
      revokeBlobUrls(id);
    } catch (err) {
      if (cacheMutated) {
        bumpPackEpoch(id);
        loadInflight.delete(id);
        await clearPackCache(id, cache);
      }
      throw err;
    } finally {
      if (activeDownloadControllers.get(id) === controller) {
        activeDownloadControllers.delete(id);
      }
    }

    return {
      id,
      builtIn: false,
      installed: true,
      downloading: false,
      progress: 1,
      fileCount: manifestSamples.length,
      totalBytes,
      error: null,
    };
  });
}

export async function deleteMidiTimbrePack(id: BuiltinMidiTimbreId): Promise<MidiTimbreDownloadState> {
  const info = MIDI_TIMBRE_CATALOG.find((item) => item.id === id);
  if (!info || info.builtIn) {
    throw new Error('内置基础钢琴不可删除');
  }
  activeDownloadControllers.get(id)?.abort();
  return serializePackWrite(id, async () => {
    bumpPackEpoch(id);
    loadInflight.delete(id);
    revokeBlobUrls(id);
    const cache = await openTimbreCache();
    await clearPackCache(id, cache);

    return {
      id,
      builtIn: false,
      installed: false,
      downloading: false,
      progress: 0,
      fileCount: 0,
      totalBytes: 0,
      error: null,
    };
  });
}

export async function loadInstalledTimbreSamples(id: BuiltinMidiTimbreId): Promise<readonly TimbreSample[]> {
  if (id === 'piano') {
    const res = await fetch('/midi/piano/manifest.json', { cache: 'no-store' });
    if (!res.ok) {
      throw new Error(`内置基础钢琴加载失败（${res.status}）`);
    }
    const manifest = (await res.json()) as MidiTimbreManifest;
    return manifest.samples.map((s) => ({
      key: `piano:${s.file}`,
      url: `/midi/piano/${s.file.split('/').map(encodeURIComponent).join('/')}`,
      rootNote: s.rootNote,
      layer: s.layer ?? 'single',
    }));
  }

  const inflight = loadInflight.get(id);
  if (inflight) return inflight;

  const epoch = packMutationEpoch.get(id) ?? 0;
  const taskBox: { ref: Promise<readonly TimbreSample[]> | null } = { ref: null };
  const task = (async (): Promise<readonly TimbreSample[]> => {
    const manifest = await readManifestFromCache(id);
    if (!manifest) {
      throw new Error('该音色尚未下载');
    }
    const cache = await openTimbreCache();
    const createdUrls: string[] = [];
    const out: TimbreSample[] = [];

    try {
      for (const s of manifest.samples) {
        const key = sampleCacheKey(id, s.file);
        let blob: Blob | null = null;
        if (cache) {
          const res = await cache.match(key);
          if (res && res.ok) blob = await res.blob();
        } else {
          blob = memoryCacheFallback.get(key) ?? null;
        }
        if (!blob) {
          throw new Error('缓存音色不完整，请重新下载');
        }
        const blobUrl = URL.createObjectURL(blob);
        createdUrls.push(blobUrl);
        out.push({
          key: `${id}:${s.file}`,
          url: blobUrl,
          rootNote: s.rootNote,
          layer: s.layer ?? 'single',
        });
      }

      if ((packMutationEpoch.get(id) ?? 0) !== epoch) {
        for (const u of createdUrls) {
          try {
            URL.revokeObjectURL(u);
          } catch {
            // Ignore revoke errors
          }
        }
        throw new Error('音色缓存已变更，请重试');
      }

      revokeBlobUrls(id);
      activeBlobUrls.set(id, createdUrls);
      return out;
    } catch (err) {
      for (const u of createdUrls) {
        try {
          URL.revokeObjectURL(u);
        } catch {
          // Ignore revoke errors
        }
      }
      throw err;
    } finally {
      if (taskBox.ref && loadInflight.get(id) === taskBox.ref) {
        loadInflight.delete(id);
      }
    }
  })();
  taskBox.ref = task;

  loadInflight.set(id, task);
  return task;
}

import {
  deleteMidiTimbre,
  downloadMidiTimbre,
  getMidiTimbreStatus,
  isTauriRuntime,
  listenMidiTimbreProgress,
} from '@/desktop/tauriApi';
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

function encodeRelPath(file: string): string {
  return file.split('/').map(encodeURIComponent).join('/');
}

export async function getMidiTimbreStates(): Promise<Record<BuiltinMidiTimbreId, MidiTimbreDownloadState>> {
  const states = createInitialTimbreStates();
  if (!isTauriRuntime()) {
    return states;
  }
  try {
    const list = await getMidiTimbreStatus();
    for (const item of list) {
      const id = item.id as BuiltinMidiTimbreId;
      if (!(id in states)) continue;
      states[id] = {
        ...states[id],
        builtIn: item.builtIn,
        installed: item.installed,
        downloading: false,
        progress: item.installed ? 1 : 0,
        fileCount: item.fileCount,
        totalBytes: item.totalBytes,
        dirPath: item.dirPath,
        error: null,
      };
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : '读取音色状态失败';
    for (const id of Object.keys(states) as BuiltinMidiTimbreId[]) {
      if (!states[id].builtIn) {
        states[id].error = msg;
      }
    }
  }
  return states;
}

export async function downloadMidiTimbrePack(
  id: BuiltinMidiTimbreId,
  onProgress?: (progress: number) => void,
): Promise<MidiTimbreDownloadState> {
  const info = getMidiTimbreCatalogItem(id);
  if (info.builtIn || !info.packId) {
    throw new Error('内置基础钢琴无需下载');
  }
  if (!isTauriRuntime()) {
    throw new Error('当前环境不支持下载桌面端音色文件');
  }

  const controller = new AbortController();
  const catalog = await loadInstrumentCatalog(controller.signal);
  const pack = catalog.packs.find((p) => p.id === info.packId);
  if (!pack) {
    throw new Error(`找不到音色数据源（${info.packId}）`);
  }
  const curated = curatePackSamples(info.packId, pack.samples);
  if (curated.length === 0) {
    throw new Error(`音色数据源为空（${info.name}）`);
  }

  const files = curated.map((sample) => ({
    file: sample.file,
    rootNote: sample.rootNote,
    layer: 'single',
    bytes: sample.bytes,
    sha256: sample.sha256,
  }));

  onProgress?.(0);
  let unlisten: (() => void) | null = null;
  try {
    unlisten = await listenMidiTimbreProgress((ev) => {
      if (ev.id !== id || ev.total <= 0) return;
      onProgress?.(Math.min(1, Math.max(0, ev.completed / ev.total)));
    });
    const status = await downloadMidiTimbre(id, info.packId, files);
    onProgress?.(status.installed ? 1 : 0);
    return {
      id,
      builtIn: status.builtIn,
      installed: status.installed,
      downloading: false,
      progress: status.installed ? 1 : 0,
      fileCount: status.fileCount,
      totalBytes: status.totalBytes,
      dirPath: status.dirPath,
      error: null,
    };
  } finally {
    unlisten?.();
  }
}

export async function deleteMidiTimbrePack(id: BuiltinMidiTimbreId): Promise<MidiTimbreDownloadState> {
  const info = MIDI_TIMBRE_CATALOG.find((item) => item.id === id);
  if (!info || info.builtIn) {
    throw new Error('内置基础钢琴不可删除');
  }
  if (!isTauriRuntime()) {
    throw new Error('当前环境不支持删除桌面端音色文件');
  }
  const status = await deleteMidiTimbre(id);
  return {
    id,
    builtIn: status.builtIn,
    installed: status.installed,
    downloading: false,
    progress: 0,
    fileCount: status.fileCount,
    totalBytes: status.totalBytes,
    dirPath: status.dirPath,
    error: null,
  };
}

async function fetchManifestSamples(
  manifestUrl: string,
  baseUrlPrefix: string,
  id: BuiltinMidiTimbreId,
): Promise<readonly TimbreSample[]> {
  const res = await fetch(manifestUrl, { cache: 'no-store' });
  if (!res.ok) {
    throw new Error(`音色未下载或清单缺失（${res.status}）`);
  }
  const manifest = (await res.json()) as MidiTimbreManifest;
  if (!manifest || manifest.id !== id || !Array.isArray(manifest.samples) || manifest.samples.length === 0) {
    throw new Error(`音色清单无效（${id}）`);
  }
  return manifest.samples.map((s) => ({
    key: `${id}:${s.file}`,
    url: `${baseUrlPrefix}/${encodeRelPath(s.file)}`,
    rootNote: s.rootNote,
    layer: s.layer ?? 'single',
  }));
}

export async function loadInstalledTimbreSamples(id: BuiltinMidiTimbreId): Promise<readonly TimbreSample[]> {
  if (isTauriRuntime()) {
    try {
      return await fetchManifestSamples(
        `/local-midi-timbres/${id}/manifest.json`,
        `/local-midi-timbres/${id}`,
        id,
      );
    } catch (err) {
      if (id === 'piano') {
        return fetchManifestSamples('/midi/piano/manifest.json', '/midi/piano', 'piano');
      }
      throw err;
    }
  }

  if (id === 'piano') {
    return fetchManifestSamples('/midi/piano/manifest.json', '/midi/piano', 'piano');
  }
  throw new Error('该音色尚未下载');
}

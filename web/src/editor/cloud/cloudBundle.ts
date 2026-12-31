// 编辑器云端保存的打包 / 上传 / 读回（2026-10-08）。
// 一个版本 = 清单 JSON（记录本身，不含 updatedAt / 同步标记 + 各资产的文件名→哈希）+ 它引用的文件
// （音频 / 主背景 / 其余难度的背景 / 内嵌音效 / 谱面集其余难度），全部按 SHA-256 内容寻址：
// 内容没变的文件不重传（服务端 /blobs/check 查缺），清单没变 → 服务端回 unchanged、不新增版本。
// 读回 = 下载清单与全部引用文件 → 写进本机缓存（先清同 id 旧资产）并标为已同步 + 一次保存点（快照）。

import { packCloudMidi, publishWithCloudMidi, unpackCloudMidi, type CloudMidiRefs, type RestoredMidi } from '../midi/cloudMidi';
import { listMidiTrackKeys } from '../midi/midiStore';
import type { StoredDifficulty } from '../beatmap/difficultySet';
import type { EditorProjectStore, ProjectAssetStore, StoredProject } from '../persistence/localStore';
import type { CloudApi, CloudSaveSummary } from './cloudApi';
import { CloudJsonBudget, CLOUD_MAX_BLOB_BYTES, CLOUD_MAX_BLOBS, CLOUD_MAX_EXPANDED_BYTES, CLOUD_MAX_MANIFEST_BYTES, cloudManifestReferences, parseCloudJson, validateCloudBudget, validateCloudJsonText, validateCloudManifest, validateCloudManifestForSave } from './cloudManifestPolicy';
import { generateBeatmapThumbnail } from './cloudThumbnail';

export const CLOUD_MANIFEST_VERSION = 1;
const VIDEO_FILE = /\.(mp4|m4v|webm|avi|mov|wmv|flv|mkv)$/i;

interface NamedRef {
  filename: string;
  sha: string;
}

export interface CloudManifest {
  v: typeof CLOUD_MANIFEST_VERSION;
  project: Omit<StoredProject, 'updatedAt' | 'cloudSyncedAt' | 'localFolderName' | 'localSourceFolder' | 'localFolderPath'>;
  audio: NamedRef | null;
  background: NamedRef | null;
  thumbnail?: NamedRef | null;
  backgroundFiles: NamedRef[];
  embeddedSamples: NamedRef[];
  difficulties: { id: string; sha: string }[];
  /** 谱面附带文件（皮肤图 / storyboard；2026-10-09）。没有时不写这个键：老文件的清单哈希不变。 */
  extraFiles?: NamedRef[];
  /** 旧版本和没有 MIDI 的项目不含此键。 */
  midi?: CloudMidiRefs;
}

export interface CloudBundle {
  manifest: CloudManifest;
  manifestBlob: Blob;
  manifestSha: string;
  /** 哈希 → 内容（含清单本身）。 */
  blobs: Map<string, Blob>;
}

export async function sha256Hex(blob: Blob): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', await blob.arrayBuffer());
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

const jsonBlob = (value: unknown) => {
  const text = JSON.stringify(value);
  validateCloudJsonText(text);
  return new Blob([text], { type: 'application/json' });
};

// Use the same allowlist on upload and restore. A remote manifest cannot bind a project to a local folder.
function cloudProject(record: CloudManifest['project'], extraFiles = record.extraFiles): CloudManifest['project'] {
  const { id, version, name, beatmap, formatVersion, sampleMap, audioRef, embeddedSamples, difficultySet, createdAt } = record;
  return { id, version, name, beatmap, formatVersion, sampleMap, audioRef, embeddedSamples, difficultySet, createdAt,
    ...(record.isLiveCopy === true ? { isLiveCopy: true } : {}),
    ...(extraFiles?.length ? { extraFiles } : {}) };
}

export async function buildCloudBundle(record: StoredProject, assets: ProjectAssetStore, midiProjectId: string = record.id): Promise<CloudBundle> {
  record = structuredClone(record); // 必须在第一次资产读取前固定数据，避免等待期间混入新编辑。
  const blobs = new Map<string, Blob>();
  const jsonBudget = new CloudJsonBudget();
  const add = async (blob: Blob): Promise<string> => {
    const sha = await sha256Hex(blob);
    blobs.set(sha, blob);
    return sha;
  };
  const named = async (r: { filename: string; blob: Blob } | null): Promise<NamedRef | null> =>
    r ? { filename: r.filename, sha: await add(r.blob) } : null;

  const midi = await packCloudMidi(midiProjectId, record.difficultySet?.entries.map(e => e.id) ?? ['main'], add, track => {
    jsonBudget.consume(track);
    return jsonBlob(track);
  });
  const audio = await named(await assets.loadAudio(record.id));
  if (record.audioRef && audio?.filename !== record.audioRef.filename) throw new Error(`缺少工程音频：${record.audioRef.filename}`);
  const storedBackground = await assets.loadBackground(record.id);
  const background = await named(storedBackground);
  const storedBackgroundFiles = await assets.listBackgroundFiles(record.id);
  const backgroundFiles: NamedRef[] = [];
  for (const f of storedBackgroundFiles) backgroundFiles.push({ filename: f.filename, sha: await add(f.blob) });
  const embeddedSamples: NamedRef[] = [];
  for (const filename of record.embeddedSamples) {
    const blob = await assets.loadEmbeddedSample(record.id, filename);
    if (!blob) throw new Error(`缺少内嵌音效：${filename}`);
    embeddedSamples.push({ filename, sha: await add(blob) });
  }
  const difficulties: { id: string; sha: string }[] = [];
  for (const e of record.difficultySet?.entries ?? []) {
    if (e.id === record.difficultySet?.currentId) continue;
    const stored = await assets.loadDifficulty(record.id, e.id);
    if (!stored) throw new Error(`缺少难度文件：${e.filename}`);
    jsonBudget.consume(stored);
    difficulties.push({ id: e.id, sha: await add(jsonBlob(stored)) });
  }

  const extraFiles: NamedRef[] = [];
  const extraNames = record.extraFiles?.filter((filename) => !VIDEO_FILE.test(filename));
  for (const filename of extraNames ?? []) {
    const blob = await assets.loadExtraFile(record.id, filename);
    if (!blob) throw new Error(`缺少附带文件：${filename}`);
    extraFiles.push({ filename, sha: await add(blob) });
  }

  const previewSource = storedBackground ?? storedBackgroundFiles[0];
  const thumbnail = previewSource ? await named(await generateBeatmapThumbnail(previewSource.blob)) : null;

  const project = cloudProject(record, extraNames);
  const manifest: CloudManifest = {
    v: CLOUD_MANIFEST_VERSION,
    project,
    audio,
    background,
    backgroundFiles,
    embeddedSamples,
    difficulties,
    ...(extraFiles.length ? { extraFiles } : {}),
    ...(midi ? { midi } : {}),
    ...(thumbnail ? { thumbnail } : {}),
  };
  jsonBudget.consume(manifest);
  const manifestBlob = jsonBlob(manifest);
  const manifestSha = await add(manifestBlob);
  validateCloudBudget(manifest, manifestSha, new Map([...blobs].map(([sha, blob]) => [sha, blob.size])));
  return { manifest, manifestBlob, manifestSha, blobs };
}

const CLOUD_TRANSFER_CONCURRENCY = 4;
export const CLOUD_CONFLICT_BACKOFF_MS = [250, 600, 1200] as const;

async function retryCloudConflict<T>(
  fn: () => Promise<T>,
  backoffMs: readonly number[] = CLOUD_CONFLICT_BACKOFF_MS,
): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await fn();
    } catch (err) {
      if ((err as { status?: number })?.status !== 409 || attempt >= backoffMs.length) throw err;
      await new Promise(resolve => setTimeout(resolve, backoffMs[attempt]));
    }
  }
}

/** 每批最多 4 个文件，累计在途请求体不超过单个大文件的上限。 */
export async function uploadCloudBundle(
  api: CloudApi,
  bundle: CloudBundle,
  meta: { fileKey: string; name: string },
  onProgress?: (done: number, total: number) => void,
): Promise<{ save: CloudSaveSummary; unchanged: boolean }> {
  validateCloudManifestForSave(bundle.manifest);
  validateCloudBudget(bundle.manifest, bundle.manifestSha, new Map([...bundle.blobs].map(([sha, blob]) => [sha, blob.size])));
  const shas = [...bundle.blobs.keys()];
  const missing = await api.missingBlobs(shas);
  let done = 0;
  onProgress?.(0, missing.length);
  for (let i = 0; i < missing.length;) {
    const batch: { sha: string; blob: Blob }[] = [];
    let bytes = 0;
    while (i < missing.length && batch.length < CLOUD_TRANSFER_CONCURRENCY) {
      const sha = missing[i];
      const blob = bundle.blobs.get(sha);
      if (!blob || blob.size > CLOUD_MAX_BLOB_BYTES) throw new Error('云端请求的文件不在上传范围内');
      if (bytes + blob.size > CLOUD_MAX_BLOB_BYTES) break;
      batch.push({ sha, blob });
      bytes += blob.size;
      i++;
    }
    const results = await Promise.allSettled(batch.map(async ({ sha, blob }) => {
      await retryCloudConflict(() => api.putBlob(sha, blob));
      onProgress?.(++done, missing.length);
    }));
    const failed = results.find(result => result.status === 'rejected');
    if (failed) throw failed.reason;
  }
  const body = { fileKey: meta.fileKey, name: meta.name, manifest: bundle.manifestSha, blobs: shas };
  return retryCloudConflict(() => api.createSave(body));
}

export interface RestoredFile {
  record: StoredProject;
  midi?: RestoredMidi;
  audio: { filename: string; blob: Blob } | null;
  background: { filename: string; blob: Blob } | null;
  backgroundFiles: { filename: string; blob: Blob }[];
  embeddedSamples: { filename: string; blob: Blob }[];
  difficulties: { id: string; stored: StoredDifficulty }[];
  extraFiles: { filename: string; blob: Blob }[];
}

/** 下载一个版本的清单与全部引用文件（清单不是本站格式 → 抛错）。 */
export async function downloadCloudSave(api: Pick<CloudApi, 'getSave' | 'getBlob'>, saveId: string, signal?: AbortSignal,
  validateManifest: (manifest: unknown) => void = validateCloudManifest,
): Promise<RestoredFile> {
  signal?.throwIfAborted();
  const detail = await api.getSave(saveId, signal);
  if (!Array.isArray(detail.blobs) || detail.blobs.length > CLOUD_MAX_BLOBS || !detail.blobs.includes(detail.manifest)) throw new Error('云端记录格式不对');
  const allowed = new Set(detail.blobs);
  const blobs = new Map<string, Blob>();
  let bytes = 0;
  const getBlob = async (sha: string, maxBytes: number, downloadSignal?: AbortSignal) => {
    signal?.throwIfAborted();
    if (!/^[a-f0-9]{64}$/.test(sha) || !allowed.has(sha)) throw new Error('地图引用了未发送的文件');
    const cached = blobs.get(sha);
    if (cached) return cached;
    const blob = await api.getBlob(sha, downloadSignal, maxBytes);
    downloadSignal?.throwIfAborted();
    bytes += blob.size;
    if (blob.size > maxBytes || bytes > CLOUD_MAX_EXPANDED_BYTES) throw new Error('地图超过安全加载限制');
    if (await sha256Hex(blob) !== sha) throw new Error('地图文件不完整，请重试');
    signal?.throwIfAborted();
    blobs.set(sha, blob);
    return blob;
  };
  const manifestBlob = await getBlob(detail.manifest, CLOUD_MAX_MANIFEST_BYTES, signal);
  if (manifestBlob.size > CLOUD_MAX_MANIFEST_BYTES) throw new Error('地图清单超过安全加载限制');
  let parsed: unknown;
  try {
    parsed = parseCloudJson(await manifestBlob.text());
  } catch {
    throw new Error('云端记录格式不对');
  }
  validateManifest(parsed);
  const manifest = { ...parsed as CloudManifest };
  // 预览属于云端列表。即使它丢失或损坏，也不应阻止工程恢复。
  delete manifest.thumbnail;
  // 先取唯一文件并核对按引用展开的预算，之后才逐难度解析；禁止无界 Promise.all。
  const pending = [...new Set(cloudManifestReferences(manifest))].filter((sha) => !blobs.has(sha));
  const controller = new AbortController();
  const downloadSignal = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
  for (let start = 0; start < pending.length;) {
    downloadSignal.throwIfAborted();
    const remainingBytes = CLOUD_MAX_EXPANDED_BYTES - bytes;
    const count = Math.min(CLOUD_TRANSFER_CONCURRENCY, pending.length - start,
      Math.max(1, Math.floor(remainingBytes / CLOUD_MAX_BLOB_BYTES)));
    // Reserve each in-flight response's full allowance before starting any reads.
    const cap = Math.min(CLOUD_MAX_BLOB_BYTES, remainingBytes);
    try {
      await Promise.all(pending.slice(start, start + count).map((sha) => getBlob(sha, cap, downloadSignal)));
    } catch (error) {
      controller.abort();
      throw error;
    }
    start += count;
  }
  validateCloudBudget(manifest, detail.manifest, new Map([...blobs].map(([sha, blob]) => [sha, blob.size])));
  const jsonBudget = new CloudJsonBudget();
  jsonBudget.consume(manifest);
  const fetchNamed = (r: NamedRef) => ({ filename: r.filename, blob: blobs.get(r.sha)! });
  const midi = manifest.midi ? await unpackCloudMidi(manifest.midi, blobs, async blob => {
    signal?.throwIfAborted();
    const value = parseCloudJson(await blob.text());
    jsonBudget.consume(value);
    return value;
  }) : undefined;
  const now = Date.now();
  const record: StoredProject = { ...cloudProject(manifest.project), updatedAt: now, cloudSyncedAt: now };
  const difficulties: RestoredFile['difficulties'] = [];
  for (const d of manifest.difficulties) {
    signal?.throwIfAborted();
    const stored = parseCloudJson(await blobs.get(d.sha)!.text());
    jsonBudget.consume(stored);
    signal?.throwIfAborted();
    difficulties.push({ id: d.id, stored: stored as StoredDifficulty });
  }
  signal?.throwIfAborted();
  return {
    record,
    ...(midi ? { midi } : {}),
    audio: manifest.audio ? fetchNamed(manifest.audio) : null,
    background: manifest.background ? fetchNamed(manifest.background) : null,
    backgroundFiles: manifest.backgroundFiles.map(fetchNamed),
    embeddedSamples: manifest.embeddedSamples.map(fetchNamed),
    difficulties,
    extraFiles: (manifest.extraFiles ?? []).map(fetchNamed),
  };
}

/** Inspect the target ID, including a local save point that can outlive the draft. */
export function hasLocalUnsynced(
  local: Pick<StoredProject, 'updatedAt' | 'cloudSyncedAt' | 'unsavedChanges'> | null | undefined,
  snapshotTime?: number | null,
): boolean {
  if (!local) return snapshotTime != null;
  const synced = local.cloudSyncedAt;
  return !!local.unsavedChanges || synced === undefined || !Number.isFinite(synced) ||
    !(synced >= local.updatedAt && (snapshotTime == null || synced >= snapshotTime));
}

function sameLocalVersion(before: StoredProject | null, current: StoredProject | undefined): boolean {
  if (!before || !current) return !before && !current;
  return before.updatedAt === current.updatedAt && before.cloudSyncedAt === current.cloudSyncedAt &&
    before.unsavedChanges === current.unsavedChanges && before.isLiveCopy === current.isLiveCopy;
}

/** A changed local version or existing MIDI requires a separate ID. */
export async function writeRestoredFile(
  store: EditorProjectStore, _assets: ProjectAssetStore, r: RestoredFile, activeId?: string | null,
  opts?: { forceCopy?: boolean; isCurrent?: () => boolean },
): Promise<void> {
  const { midi, record, ...assets } = r;
  const { id } = record;
  const [local, snapshot] = await Promise.all([store.load(id), store.loadSnapshot(id)]);
  const live = record.isLiveCopy === true || id.startsWith('live_p_') || local?.isLiveCopy === true || snapshot?.isLiveCopy === true;
  const target = live ? { ...record, isLiveCopy: true } : record;
  const copy = opts?.forceCopy || hasLocalUnsynced(local, snapshot?.updatedAt) || (midi && activeId === id) ||
    (await listMidiTrackKeys()).some(key => key.startsWith(id + ':'));
  if (!copy) {
    const changed = new Error('本机工程在读取期间已变化');
    try {
      await publishWithCloudMidi(id, midi, (committedMidi) => store.replaceWithAssets(target, { ...assets, ...committedMidi }, opts?.isCurrent, (current, saved) => {
        if (!sameLocalVersion(local, current) || !sameLocalVersion(snapshot, saved) ||
            hasLocalUnsynced(current, saved?.updatedAt)) throw changed;
      }));
      r.record = target;
      return;
    } catch (error) {
      // publishWithCloudMidi rolls back staged tracks before we retry under a fresh ID.
      if (error !== changed) throw error;
    }
  }
  const independent = { ...target, id: 'p_' + crypto.randomUUID() };
  delete independent.cloudSyncedAt;
  await publishWithCloudMidi(independent.id, midi, (committedMidi) => store.replaceWithAssets(independent, { ...assets, ...committedMidi }, opts?.isCurrent));
  r.record = independent;
}

// Phase 8：工程本地存取（IndexedDB via idb）+ 自动保存调度。
// - EditorProjectStore：save/load/list/delete + loadLast（记录最后打开）；
//   后端可注入（测试用内存 stub），默认 idb（库 osu-sound-library-editor）。
// - AutosaveScheduler：600ms 防抖合并保存；flush 立即保存（beforeunload/Ctrl+S 兜底）。
// Phase 9：同库新增资产 store（DB_VERSION 1→2）：audio/backgrounds（key=工程 id）、
// embeddedSamples（key=工程 id|文件名）——.osz 导入的音频/背景/内嵌样本 blob。
// ProjectAssetStore 负责资产读写与工程删除时的级联清理。
// 2026-10-08 谱面集难度切换（DB_VERSION 2→3）：新增 difficulties store（key=工程 id|难度 id）存谱面集
// 其余难度；其余难度用的不同背景存 backgrounds store 的「工程 id|文件名」键（主背景仍是「工程 id」键）。
// 2026-10-08 云端保存（DB_VERSION 3→4）：新增 snapshots store（key=文件 id）= 最近一次按「保存」时的记录
// （替换地图时放弃旧修改可退回它）；最近打开的一份即使已同步也保留，见localCache.ts。

import { openDB, type IDBPDatabase } from 'idb';
import type { StoredDifficulty } from '../beatmap/difficultySet';
import type { StoredCustomMidiSample } from '../midi/midiStore';
import type { MidiTrack } from '../midi/midiTrack';
import type { EditorProjectFile } from './projectFile';

export interface StoredProject extends EditorProjectFile {
  id: string;
  /** 最近一次存进云端时的 updatedAt；只清理其它已同步旧缓存，保留最后打开的谱面。 */
  cloudSyncedAt?: number;
  unsavedChanges?: boolean;
  neverSaved?: boolean;
  /** 旧版本的文件夹名，不能据此决定覆盖目标。 */
  localFolderName?: string;
  /** 直播副本退出房间后可使用普通工程 ID，仍不得按原谱面集 ID 覆盖目录。 */
  isLiveCopy?: boolean;
  /** 只有仍属于当前 Songs 根目录的完整路径才允许原地保存。 */
  localFolderPath?: string;
  localSourceFolder?: string;
}

export interface ProjectSummary {
  id: string;
  name: string;
  updatedAt: number;
}

export type ProjectCacheSummary = ProjectSummary & Pick<StoredProject, 'cloudSyncedAt'>;

interface CloudSyncMarkers {
  record?: number;
  snapshot?: number;
}

function withoutSyncMarker(record: StoredProject | undefined, expected?: number) {
  if (!record || expected === undefined || record.cloudSyncedAt !== expected) return;
  const copy = { ...record };
  delete copy.cloudSyncedAt;
  return copy;
}

// Runs synchronously before the first mutation, under the same write lock as the replacement.
type CheckReplacement = (current: StoredProject | undefined, snapshot: StoredProject | undefined) => void;

export interface ProjectStoreBackend {
  clearCloudSynced(id: string, expected: CloudSyncMarkers): Promise<void>;
  getProjectSummaries(): Promise<ProjectCacheSummary[]>;
  getSnapshotTime(id: string): Promise<number | undefined>;
  markCloudSynced(id: string, updatedAt: number): Promise<void>;
  saveSnapshotWithAssets(project: StoredProject, assets: StoredProjectAssets): Promise<void>;
  getAllProjects(): Promise<StoredProject[]>;
  getProject(id: string): Promise<StoredProject | undefined>;
  putProject(project: StoredProject): Promise<void>;
  deleteProject(id: string): Promise<void>;
  getMeta(key: string): Promise<string | undefined>;
  putMeta(key: string, value: string): Promise<void>;
  /** Phase 9 资产 store（blob 记录）。 */
  putAsset(store: AssetStoreName, key: string, value: unknown): Promise<void>;
  getAsset(store: AssetStoreName, key: string): Promise<unknown>;
  deleteAsset(store: AssetStoreName, key: string): Promise<void>;
  getAssetKeys(store: AssetStoreName, projectId: string): Promise<string[]>;
  /** 2026-10-05（工作项 B）：清空 projects/meta/audio/backgrounds/embeddedSamples 全表。 */
  clearAll(): Promise<void>;
  /** 记录、快照、全部资产和最近打开指针同一事务替换。失败保留整份原文件。 */
  replaceProject(project: StoredProject, assets: StoredProjectAssets, isCurrent?: () => boolean, check?: CheckReplacement): Promise<void>;
}

export interface StoredProjectAssets {
  audio: StoredBlob | null;
  background: StoredBlob | null;
  backgroundFiles: StoredBlob[];
  embeddedSamples: StoredBlob[];
  difficulties: { id: string; stored: StoredDifficulty }[];
  extraFiles: StoredBlob[];
  midiTracks?: Record<string, MidiTrack>;
  midiSamples?: StoredCustomMidiSample[];
}

function projectAssetEntries(project: StoredProject, files: StoredProjectAssets): [AssetStoreName, string, unknown][] {
  const id = project.id;
  return [
    ['snapshots', id, structuredClone(project)],
    ['snapshots', fileKey(id, 'assets'), files],
    ...(files.audio ? [['audio', id, files.audio] as [AssetStoreName, string, unknown]] : []),
    ...(files.background ? [['backgrounds', id, files.background] as [AssetStoreName, string, unknown]] : []),
    ...files.backgroundFiles.map(f => ['backgrounds', fileKey(id, f.filename), f] as [AssetStoreName, string, unknown]),
    ...files.embeddedSamples.map(f => ['embeddedSamples', fileKey(id, f.filename), f] as [AssetStoreName, string, unknown]),
    ...files.difficulties.map(d => ['difficulties', fileKey(id, d.id), structuredClone(d.stored)] as [AssetStoreName, string, unknown]),
    ...files.extraFiles.map(f => ['extraFiles', fileKey(id, f.filename), f] as [AssetStoreName, string, unknown]),
  ];
}

/**
 * 资产 store 名（audio key=工程 id；backgrounds key=工程 id（主背景）或 工程 id|文件名（其余难度的背景）；
 * embeddedSamples key=工程 id|文件名；difficulties key=工程 id|难度 id；snapshots key=文件 id）。
 */
export type AssetStoreName = 'audio' | 'backgrounds' | 'embeddedSamples' | 'difficulties' | 'snapshots' | 'extraFiles';

const LAST_OPENED_KEY = 'lastOpenedProjectId';

// ---------------------------------------------------------------------------
// 内存后端（测试 / IndexedDB 不可用时的回退）
// ---------------------------------------------------------------------------

export function createMemoryBackend(): ProjectStoreBackend {
  const projects = new Map<string, StoredProject>();
  const meta = new Map<string, string>();
  const assets: Record<AssetStoreName, Map<string, unknown>> = {
    audio: new Map(),
    backgrounds: new Map(),
    embeddedSamples: new Map(),
    difficulties: new Map(),
    snapshots: new Map(),
    extraFiles: new Map(),
  };
  return {
    async clearCloudSynced(id, expected) {
      const record = withoutSyncMarker(projects.get(id), expected.record);
      const snapshot = withoutSyncMarker(assets.snapshots.get(id) as StoredProject | undefined, expected.snapshot);
      if (record) projects.set(id, record);
      if (snapshot) assets.snapshots.set(id, snapshot);
    },
    async markCloudSynced(id, updatedAt) {
      const clear = (item: StoredProject | undefined) => {
        if (item?.updatedAt !== updatedAt) return;
        const copy: StoredProject = { ...item, cloudSyncedAt: updatedAt, unsavedChanges: false };
        delete copy.neverSaved;
        return copy;
      };
      const p = clear(projects.get(id)); if (p) projects.set(id, p);
      const snap = clear(assets.snapshots.get(id) as StoredProject | undefined); if (snap) assets.snapshots.set(id, snap);
    },
    async saveSnapshotWithAssets(project, files) { const p = structuredClone(project); const a = structuredClone(files); assets.snapshots.set(p.id, p); assets.snapshots.set(fileKey(p.id, 'assets'), a); },
    async getProjectSummaries() {
      return [...projects.values()].map(({ id, name, updatedAt, cloudSyncedAt }) => ({ id, name, updatedAt, cloudSyncedAt }));
    },
    async getSnapshotTime(id) { return (assets.snapshots.get(id) as StoredProject | undefined)?.updatedAt; },
    async getAllProjects() {
      return structuredClone([...projects.values()]);
    },
    async getProject(id) {
      return structuredClone(projects.get(id));
    },
    async putProject(p) {
      projects.set(p.id, structuredClone(p));
    },
    async deleteProject(id) {
      projects.delete(id);
    },
    async getMeta(key) {
      return meta.get(key);
    },
    async putMeta(key, value) {
      meta.set(key, value);
    },
    async putAsset(store, key, value) {
      assets[store].set(key, value);
    },
    async getAsset(store, key) {
      return assets[store].get(key);
    },
    async deleteAsset(store, key) {
      assets[store].delete(key);
    },
    async getAssetKeys(store, projectId) {
      return [...assets[store].keys()].filter(key => key.startsWith(projectId + '|'));
    },
    async replaceProject(project, files, isCurrent, check) {
      // 先完成可能失败的克隆，再同步发布；内存后端与 IndexedDB 的原子语义一致。
      if (isCurrent && !isCurrent()) throw new DOMException('工程已变化', 'AbortError');
      const record = structuredClone(project);
      const entries = structuredClone(projectAssetEntries(record, files));
      check?.(structuredClone(projects.get(record.id)), structuredClone(assets.snapshots.get(record.id)) as StoredProject | undefined);
      for (const store of Object.values(assets)) {
        for (const key of store.keys()) if (key === record.id || key.startsWith(`${record.id}|`)) store.delete(key);
      }
      for (const [store, key, value] of entries) assets[store].set(key, value);
      projects.set(record.id, record);
      meta.set(LAST_OPENED_KEY, record.id);
    },
    async clearAll() {
      projects.clear();
      meta.clear();
      for (const store of Object.values(assets)) store.clear();
    },
  };
}

// ---------------------------------------------------------------------------
// idb 后端
// ---------------------------------------------------------------------------

const DB_NAME = 'osu-sound-library-editor';
/**
 * Phase 9：v1→v2 新增 audio/backgrounds/embeddedSamples 资产 store；2026-10-08 v2→v3 新增 difficulties；v3→v4 新增 snapshots；
 * 2026-10-09 v4→v5 新增 extraFiles（谱面附带文件：皮肤图 / storyboard，key=工程 id|包内路径）。
 */
export const EDITOR_DB_VERSION = 6;
const DB_VERSION = EDITOR_DB_VERSION;
const PROJECTS_STORE = 'projects';
const META_STORE = 'meta';
const AUDIO_STORE: AssetStoreName = 'audio';
const BACKGROUNDS_STORE: AssetStoreName = 'backgrounds';
const EMBEDDED_STORE: AssetStoreName = 'embeddedSamples';
const DIFFICULTIES_STORE: AssetStoreName = 'difficulties';
const SNAPSHOTS_STORE: AssetStoreName = 'snapshots';
const EXTRA_STORE: AssetStoreName = 'extraFiles';

let dbPromise: Promise<IDBPDatabase> | null = null;

function editorDb(): Promise<IDBPDatabase> {
  if (!dbPromise) {
    const req = openDB(DB_NAME, DB_VERSION, {
      upgrade(d, oldVersion, _newVersion, tx) {
        if (oldVersion < 1) {
          d.createObjectStore(PROJECTS_STORE, { keyPath: 'id' });
          d.createObjectStore(META_STORE);
        }
        if (oldVersion < 2) {
          d.createObjectStore(AUDIO_STORE);
          d.createObjectStore(BACKGROUNDS_STORE);
          d.createObjectStore(EMBEDDED_STORE);
        }
        if (oldVersion < 3) d.createObjectStore(DIFFICULTIES_STORE);
        if (oldVersion < 4) d.createObjectStore(SNAPSHOTS_STORE);
        if (oldVersion < 5) d.createObjectStore(EXTRA_STORE);
        if (oldVersion < 6) {
          // Indexes populate from existing records during the atomic version upgrade.
          tx.objectStore(PROJECTS_STORE).createIndex('summary', ['id', 'updatedAt', 'name']);
          tx.objectStore(PROJECTS_STORE).createIndex('synced', 'cloudSyncedAt');
          tx.objectStore(SNAPSHOTS_STORE).createIndex('savedTime', ['id', 'updatedAt']);
        }
      },
      blocking() {
        if (dbPromise === req) dbPromise = null;
        void req.then((d) => d.close()).catch(() => {});
      },
      terminated() {
        if (dbPromise === req) dbPromise = null;
      },
    });
    req.then((d) => {
      d.addEventListener('versionchange', () => {
        if (dbPromise === req) dbPromise = null;
        d.close();
      });
    }).catch(() => {});
    dbPromise = req;
    dbPromise.catch(() => {
      if (dbPromise === req) dbPromise = null;
    });
  }
  return dbPromise;
}

function wrapQuotaError(error: unknown): never {
  const err = error as { name?: string; code?: number } | null;
  const isQuota =
    err?.name === 'QuotaExceededError' ||
    (typeof DOMException !== 'undefined' && error instanceof DOMException && error.code === DOMException.QUOTA_EXCEEDED_ERR);
  if (isQuota) {
    throw new Error('本地浏览器存储空间不足，请清理旧缓存或先导出工程后再试。', { cause: error });
  }
  throw error;
}

function createIdbBackend(): ProjectStoreBackend {
  return {
    async clearCloudSynced(id, expected) {
      const db = await editorDb();
      const tx = db.transaction([PROJECTS_STORE, SNAPSHOTS_STORE], 'readwrite');
      const ps = tx.objectStore(PROJECTS_STORE), ss = tx.objectStore(SNAPSHOTS_STORE);
      const record = withoutSyncMarker(await ps.get(id), expected.record);
      const snapshot = withoutSyncMarker(await ss.get(id), expected.snapshot);
      if (record) await ps.put(record);
      if (snapshot) await ss.put(snapshot, id);
      await tx.done;
    },
    async markCloudSynced(id, updatedAt) {
      const clear = (item: StoredProject | undefined) => {
        if (item?.updatedAt !== updatedAt) return;
        const copy: StoredProject = { ...item, cloudSyncedAt: updatedAt, unsavedChanges: false };
        delete copy.neverSaved;
        return copy;
      };
      const db = await editorDb(); const tx = db.transaction([PROJECTS_STORE, SNAPSHOTS_STORE], 'readwrite');
      const ps = tx.objectStore(PROJECTS_STORE), ss = tx.objectStore(SNAPSHOTS_STORE);
      const p = clear(await ps.get(id) as StoredProject | undefined); if (p) await ps.put(p);
      const snap = clear(await ss.get(id) as StoredProject | undefined); if (snap) await ss.put(snap, id);
      await tx.done;
    },
    async saveSnapshotWithAssets(project, files) {
      const db = await editorDb();
      const tx = db.transaction(SNAPSHOTS_STORE, 'readwrite');
      try {
        await tx.store.put(project, project.id);
        await tx.store.put(files, fileKey(project.id, 'assets'));
        await tx.done;
      } catch (error) {
        try { tx.abort(); } catch { /* 失败事务可能已自动中止 */ }
        await tx.done.catch(() => {});
        wrapQuotaError(error);
      }
    },
    async getProjectSummaries() {
      const db = await editorDb();
      const tx = db.transaction(PROJECTS_STORE);
      const synced = new Map<string, number>();
      const summaries: ProjectCacheSummary[] = [];
      let cursor = await tx.store.index('synced').openKeyCursor();
      while (cursor) {
        synced.set(String(cursor.primaryKey), Number(cursor.key));
        cursor = await cursor.continue();
      }
      let summaryCursor = await tx.store.index('summary').openKeyCursor();
      while (summaryCursor) {
        const [id, updatedAt, name] = summaryCursor.key as [string, number, string];
        summaries.push({ id, updatedAt, name, cloudSyncedAt: synced.get(id) });
        summaryCursor = await summaryCursor.continue();
      }
      return summaries;
    },
    async getSnapshotTime(id) {
      const db = await editorDb();
      const cursor = await db.transaction(SNAPSHOTS_STORE).store.index('savedTime')
        .openKeyCursor(IDBKeyRange.bound([id], [id, []]));
      return cursor ? (cursor.key as [string, number])[1] : undefined;
    },
    async getAllProjects() {
      const db = await editorDb();
      return (await db.getAll(PROJECTS_STORE)) as StoredProject[];
    },
    async getProject(id) {
      const db = await editorDb();
      return (await db.get(PROJECTS_STORE, id)) as StoredProject | undefined;
    },
    async putProject(p) {
      try {
        const db = await editorDb();
        await db.put(PROJECTS_STORE, p);
      } catch (error) {
        wrapQuotaError(error);
      }
    },
    async deleteProject(id) {
      const db = await editorDb();
      await db.delete(PROJECTS_STORE, id);
    },
    async getMeta(key) {
      const db = await editorDb();
      return (await db.get(META_STORE, key)) as string | undefined;
    },
    async putMeta(key, value) {
      try {
        const db = await editorDb();
        await db.put(META_STORE, value, key);
      } catch (error) {
        wrapQuotaError(error);
      }
    },
    async putAsset(store, key, value) {
      try {
        const db = await editorDb();
        await db.put(store, value, key);
      } catch (error) {
        wrapQuotaError(error);
      }
    },
    async getAsset(store, key) {
      const db = await editorDb();
      return (await db.get(store, key)) as unknown;
    },
    async deleteAsset(store, key) {
      const db = await editorDb();
      await db.delete(store, key);
    },
    async getAssetKeys(store, projectId) {
      const db = await editorDb();
      // '}' immediately follows the '|' separator in IndexedDB string ordering.
      return (await db.getAllKeys(store, IDBKeyRange.bound(projectId + '|', projectId + '}', false, true))) as string[];
    },
    async replaceProject(project, files, isCurrent, check) {
      const entries = projectAssetEntries(project, files);
      const db = await editorDb();
      const assetStores = [AUDIO_STORE, BACKGROUNDS_STORE, EMBEDDED_STORE, DIFFICULTIES_STORE, SNAPSHOTS_STORE, EXTRA_STORE];
      const tx = db.transaction([PROJECTS_STORE, META_STORE, ...assetStores], 'readwrite');
      try {
        if (check) {
          const [current, snapshot] = await Promise.all([
            tx.objectStore(PROJECTS_STORE).get(project.id),
            tx.objectStore(SNAPSHOTS_STORE).get(project.id),
          ]);
          check(current, snapshot);
        }
        const prefix = `${project.id}|`;
        for (const name of assetStores) {
          const store = tx.objectStore(name);
          await store.delete(project.id);
          let cursor = await store.openKeyCursor(IDBKeyRange.bound(prefix, project.id + '}', false, true));
          while (cursor && typeof cursor.key === 'string' && cursor.key.startsWith(prefix)) {
            await store.delete(cursor.key);
            cursor = await cursor.continue();
          }
        }
        for (const [store, key, value] of entries) await tx.objectStore(store).put(value, key);
        await tx.objectStore(PROJECTS_STORE).put(project);
        await tx.objectStore(META_STORE).put(project.id, LAST_OPENED_KEY);
        if (isCurrent && !isCurrent()) throw new DOMException('工程已变化', 'AbortError');
        await tx.done;
      } catch (error) {
        try { tx.abort(); } catch { /* 失败事务可能已自动中止 */ }
        await tx.done.catch(() => {});
        wrapQuotaError(error);
      }
    },
    async clearAll() {
      const db = await editorDb();
      for (const store of [PROJECTS_STORE, META_STORE, AUDIO_STORE, BACKGROUNDS_STORE, EMBEDDED_STORE, DIFFICULTIES_STORE, SNAPSHOTS_STORE, EXTRA_STORE] as const) {
        await db.clear(store);
      }
    },
  };
}

// ---------------------------------------------------------------------------
// 门面
// ---------------------------------------------------------------------------

// （2026-10-05「每次进入编辑器清空缓存」的 clearAllEditorData 已于 2026-10-08 删除：
//  本机缓存改为保留到存进云端为止，启动清理见 localCache.ts。）

export class EditorProjectStore {
  private readonly backend: ProjectStoreBackend;

  constructor(backend?: ProjectStoreBackend) {
    this.backend = backend ?? (typeof indexedDB !== 'undefined' ? createIdbBackend() : createMemoryBackend());
  }

  /** 保存工程，默认记录为最后打开；后台回写可跳过此记录。 */
  async save(project: StoredProject, opts?: { updateLastOpened?: boolean }): Promise<void> {
    await this.backend.putProject(project);
    if (opts?.updateLastOpened !== false) await this.backend.putMeta(LAST_OPENED_KEY, project.id);
  }

  /** 云端恢复的原子提交；不先删除原资产，不发布半份文件。 */
  async replaceWithAssets(project: StoredProject, assets: StoredProjectAssets, isCurrent?: () => boolean, check?: CheckReplacement): Promise<void> {
    await this.backend.replaceProject(project, assets, isCurrent, check);
  }

  /** 读取工程（深拷贝，改写返回值不影响库内记录）。不存在 → null。 */
  async load(id: string): Promise<StoredProject | null> {
    const p = await this.backend.getProject(id);
    return p === undefined ? null : structuredClone(p);
  }

  /** 工程列表（updatedAt 降序）。 */
  async list(): Promise<ProjectSummary[]> {
    const all = await this.backend.getProjectSummaries();
    return all
      .map((p) => ({ id: p.id, name: p.name, updatedAt: p.updatedAt }))
      .sort((a, b) => b.updatedAt - a.updatedAt);
  }

  /** 全部记录（启动清理 / 恢复用；拷贝）。 */
  async cacheSummaries(): Promise<ProjectCacheSummary[]> { return this.backend.getProjectSummaries(); }
  async lastOpenedId(): Promise<string | undefined> { return this.backend.getMeta(LAST_OPENED_KEY); }
  async snapshotTime(id: string): Promise<number | undefined> { return this.backend.getSnapshotTime(id); }

  async listAll(): Promise<StoredProject[]> {
    return structuredClone(await this.backend.getAllProjects());
  }

  async delete(id: string): Promise<void> {
    await this.backend.deleteProject(id);
    await this.backend.deleteAsset(SNAPSHOTS_STORE, id);
    await this.backend.deleteAsset(SNAPSHOTS_STORE, fileKey(id, 'assets'));
    if ((await this.backend.getMeta(LAST_OPENED_KEY)) === id) await this.backend.putMeta(LAST_OPENED_KEY, '');
  }

  // ---- 2026-10-08 云端保存：保存点快照 + 同步标记 ----

  /** 按「保存」时的记录快照（存取都是拷贝）。 */
  async saveSnapshot(project: StoredProject): Promise<void> {
    await this.backend.putAsset(SNAPSHOTS_STORE, project.id, structuredClone(project));
  }

  async saveSnapshotWithAssets(project: StoredProject, assets: StoredProjectAssets): Promise<void> { await this.backend.saveSnapshotWithAssets(project, assets); }
  async loadSnapshotAssets(id: string): Promise<StoredProjectAssets | null> { const assets = await this.backend.getAsset(SNAPSHOTS_STORE, fileKey(id, 'assets')); return assets === undefined ? null : structuredClone(assets as StoredProjectAssets); }

  async loadSnapshot(id: string): Promise<StoredProject | null> {
    const p = (await this.backend.getAsset(SNAPSHOTS_STORE, id)) as StoredProject | undefined;
    return p === undefined ? null : structuredClone(p);
  }

  /**
   * 标记「updatedAt 这一版已存进云端」：记录与快照里 updatedAt 相同的那份打上 cloudSyncedAt；
   * 记录已被之后的自动缓存改过（updatedAt 不同）→ 只标快照（记录仍算未同步，不会被启动清理清掉）。
   */
  async markCloudSynced(id: string, updatedAt: number): Promise<void> {
    await this.backend.markCloudSynced(id, updatedAt);
  }

  async cloudSyncMarkers(id: string): Promise<CloudSyncMarkers> {
    const [record, snapshot] = await Promise.all([this.load(id), this.loadSnapshot(id)]);
    return { record: record?.cloudSyncedAt, snapshot: snapshot?.cloudSyncedAt };
  }

  /** 只撤回删除请求发出前的同步标记，保留并发上传的新回执和所有本机资产。 */
  async clearCloudSynced(id: string, expected: CloudSyncMarkers): Promise<void> {
    await this.backend.clearCloudSynced(id, expected);
  }

  /** 恢复最近打开的工程（无 → null）。 */
  async loadLast(): Promise<StoredProject | null> {
    const id = await this.backend.getMeta(LAST_OPENED_KEY);
    if (!id) return null;
    return this.load(id);
  }

  /** 记录最后打开（工程列表切换时调用；不改动 updatedAt）。 */
  async touch(id: string): Promise<void> {
    await this.backend.putMeta(LAST_OPENED_KEY, id);
  }
}

// ---------------------------------------------------------------------------
// 工程资产存取（Phase 9：音频/背景/内嵌样本 blob）
// ---------------------------------------------------------------------------

export interface StoredBlob {
  filename: string;
  blob: Blob;
}

/**
 * 工程资产 store：audio/backgrounds 按工程 id 存一份；embeddedSamples 按
 * 「工程 id|文件名」存多份。deleteAllFor 在删除工程时级联清理。
 */
export class ProjectAssetStore {
  private readonly backend: ProjectStoreBackend;

  constructor(backend?: ProjectStoreBackend) {
    this.backend = backend ?? (typeof indexedDB !== 'undefined' ? createIdbBackend() : createMemoryBackend());
  }

  async snapshotAllFor(projectId: string): Promise<StoredProjectAssets> {
    const prefix = projectId + '|';
    const entries = async (store: AssetStoreName) => {
      if (store === EMBEDDED_STORE) {
        // A queued undo/redo can replace a pending write while the snapshot waits.
        for (;;) {
          const pending = [...this.embeddedWrites].filter(([key]) => key.startsWith(prefix));
          if (!pending.length) break;
          await Promise.all(pending.map(([, write]) => write));
        }
      }
      const keys = (await this.backend.getAssetKeys(store, projectId)).filter(k => k.startsWith(prefix)).sort();
      return Promise.all(keys.map(async key => ({ key: key.slice(prefix.length), value: await this.backend.getAsset(store, key) })));
    };
    const [audio, background, backgroundFiles, embedded, difficulties, extra] = await Promise.all([this.loadAudio(projectId), this.loadBackground(projectId), this.listBackgroundFiles(projectId), entries(EMBEDDED_STORE), entries(DIFFICULTIES_STORE), entries(EXTRA_STORE)]);
    return { audio, background, backgroundFiles, embeddedSamples: embedded.map(x => x.value as StoredBlob), difficulties: difficulties.map(x => ({ id: x.key, stored: x.value as StoredDifficulty })), extraFiles: extra.map(x => x.value as StoredBlob) };
  }

  async saveAudio(projectId: string, filename: string, blob: Blob): Promise<void> {
    await this.backend.putAsset(AUDIO_STORE, projectId, { filename, blob });
  }

  async loadAudio(projectId: string): Promise<StoredBlob | null> {
    const r = (await this.backend.getAsset(AUDIO_STORE, projectId)) as StoredBlob | undefined;
    return r?.blob ? r : null;
  }

  async saveBackground(projectId: string, filename: string, blob: Blob): Promise<void> {
    await this.backend.putAsset(BACKGROUNDS_STORE, projectId, { filename, blob });
  }

  async loadBackground(projectId: string): Promise<StoredBlob | null> {
    const r = (await this.backend.getAsset(BACKGROUNDS_STORE, projectId)) as StoredBlob | undefined;
    return r?.blob ? r : null;
  }

  async deleteBackground(projectId: string): Promise<void> {
    await this.backend.deleteAsset(BACKGROUNDS_STORE, projectId);
  }

  /** 谱面集其余难度用的背景（与主背景不同的那些）。 */
  async saveBackgroundFile(projectId: string, filename: string, blob: Blob): Promise<void> {
    await this.backend.putAsset(BACKGROUNDS_STORE, fileKey(projectId, filename), { filename, blob });
  }

  async deleteBackgroundFile(projectId: string, filename: string): Promise<void> {
    await this.backend.deleteAsset(BACKGROUNDS_STORE, fileKey(projectId, filename));
  }

  /** 按文件名取背景：与主背景同名（不分大小写）→ 主背景；否则取 saveBackgroundFile 存的那张；都没有 → null。 */
  async loadBackgroundFile(projectId: string, filename: string): Promise<StoredBlob | null> {
    const main = await this.loadBackground(projectId);
    if (main && main.filename.toLowerCase() === filename.toLowerCase()) return main;
    const r = (await this.backend.getAsset(BACKGROUNDS_STORE, fileKey(projectId, filename))) as StoredBlob | undefined;
    return r?.blob ? r : null;
  }

  /** 其余难度用的背景（saveBackgroundFile 存的那些，不含主背景；云端打包用）。 */
  async listBackgroundFiles(projectId: string): Promise<StoredBlob[]> {
    const prefix = `${projectId}|`;
    const keys = (await this.backend.getAssetKeys(BACKGROUNDS_STORE, projectId)).filter((k) => k.startsWith(prefix)).sort();
    const out: StoredBlob[] = [];
    for (const k of keys) {
      const r = (await this.backend.getAsset(BACKGROUNDS_STORE, k)) as StoredBlob | undefined;
      if (r?.blob) out.push(r);
    }
    return out;
  }

  /** 谱面集其余难度存档（存取都是拷贝：之后改源对象 / 返回值不影响库内记录）。 */
  async saveDifficulty(projectId: string, difficultyId: string, stored: StoredDifficulty): Promise<void> {
    await this.backend.putAsset(DIFFICULTIES_STORE, fileKey(projectId, difficultyId), structuredClone(stored));
  }

  async loadDifficulty(projectId: string, difficultyId: string): Promise<StoredDifficulty | null> {
    const r = (await this.backend.getAsset(DIFFICULTIES_STORE, fileKey(projectId, difficultyId))) as StoredDifficulty | undefined;
    return r === undefined ? null : structuredClone(r);
  }

  async deleteDifficulty(projectId: string, difficultyId: string): Promise<void> {
    await this.backend.deleteAsset(DIFFICULTIES_STORE, fileKey(projectId, difficultyId));
  }

  // Undo/redo is synchronous. Serialize the corresponding durable writes per filename.
  private readonly embeddedWrites = new Map<string, Promise<void>>();
  private readonly embeddedVersions = new Map<string, number>();

  embeddedVersion(projectId: string, filename: string): number {
    return this.embeddedVersions.get(fileKey(projectId, filename)) ?? 0;
  }

  private writeEmbedded(key: string, write: () => Promise<void>): Promise<void> {
    // Callers (beatmapSampleTransfer) expect per-key +1 monotonic increments (expected++).
    this.embeddedVersions.set(key, (this.embeddedVersions.get(key) ?? 0) + 1);
    const pending = this.embeddedWrites.get(key);
    const next = pending ? pending.then(write, write) : write();
    this.embeddedWrites.set(key, next);
    return next.finally(() => {
      if (this.embeddedWrites.get(key) === next) this.embeddedWrites.delete(key);
    });
  }

  async saveEmbeddedSample(projectId: string, filename: string, blob: Blob): Promise<void> {
    const key = fileKey(projectId, filename);
    await this.writeEmbedded(key, () => this.backend.putAsset(EMBEDDED_STORE, key, { filename, blob }));
  }

  async loadEmbeddedSample(projectId: string, filename: string): Promise<Blob | null> {
    const key = fileKey(projectId, filename);
    await this.embeddedWrites.get(key);
    const r = (await this.backend.getAsset(EMBEDDED_STORE, key)) as
      | StoredBlob
      | undefined;
    return r?.blob ?? null;
  }

  /** 工程内嵌样本文件名列表（按名排序）。 */
  async listEmbeddedSamples(projectId: string): Promise<string[]> {
    const prefix = `${projectId}|`;
    const keys = await this.backend.getAssetKeys(EMBEDDED_STORE, projectId);
    return keys
      .filter((k) => k.startsWith(prefix))
      .map((k) => k.slice(prefix.length))
      .sort();
  }

  async deleteEmbeddedSample(projectId: string, filename: string): Promise<void> {
    const key = fileKey(projectId, filename);
    await this.writeEmbedded(key, () => this.backend.deleteAsset(EMBEDDED_STORE, key));
  }

  /** 谱面附带文件（皮肤图 / storyboard；2026-10-09）：原样存取，filename = 包内路径（可含子目录）。 */
  async saveExtraFile(projectId: string, filename: string, blob: Blob): Promise<void> {
    await this.backend.putAsset(EXTRA_STORE, fileKey(projectId, filename), { filename, blob });
  }

  async loadExtraFile(projectId: string, filename: string): Promise<Blob | null> {
    const r = (await this.backend.getAsset(EXTRA_STORE, fileKey(projectId, filename))) as StoredBlob | undefined;
    return r?.blob ?? null;
  }

  async listExtraFiles(projectId: string): Promise<string[]> {
    const prefix = `${projectId}|`;
    const keys = await this.backend.getAssetKeys(EXTRA_STORE, projectId);
    return keys
      .filter((k) => k.startsWith(prefix))
      .map((k) => k.slice(prefix.length))
      .sort();
  }

  async deleteExtraFile(projectId: string, filename: string): Promise<void> {
    await this.backend.deleteAsset(EXTRA_STORE, fileKey(projectId, filename));
  }

  /** 工程删除级联：音频 + 背景（含其余难度的背景）+ 全部内嵌样本 + 谱面集其余难度 + 附带文件。 */
  async deleteAllFor(projectId: string): Promise<void> {
    const prefix = `${projectId}|`;
    await Promise.all([
      this.backend.deleteAsset(AUDIO_STORE, projectId),
      this.backend.deleteAsset(BACKGROUNDS_STORE, projectId),
    ]);
    await Promise.all(
      [BACKGROUNDS_STORE, EMBEDDED_STORE, DIFFICULTIES_STORE, EXTRA_STORE].map(async (store) => {
        const keys = await this.backend.getAssetKeys(store, projectId);
        await Promise.all(keys.filter((k) => k.startsWith(prefix)).map((k) => this.backend.deleteAsset(store, k)));
      }),
    );
  }
}

/** 工程内多份资产的键：工程 id|文件名（或难度 id）。 */
function fileKey(projectId: string, name: string): string {
  return `${projectId}|${name}`;
}

// ---------------------------------------------------------------------------
// 自动保存调度
// ---------------------------------------------------------------------------

export class AutosaveScheduler {
  private readonly save: () => void;
  private readonly debounceMs: number;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private disposed = false;

  constructor(save: () => void, debounceMs = 600) {
    this.save = save;
    this.debounceMs = debounceMs;
  }

  /** 有待保存变更为 true。 */
  get pending(): boolean {
    return this.timer !== null;
  }

  trigger(): void {
    if (this.disposed) return;
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      this.save();
    }, this.debounceMs);
  }

  /** 立即保存（仅在有待保存变更时触发一次）。 */
  flush(): void {
    if (this.disposed || this.timer === null) return;
    clearTimeout(this.timer);
    this.timer = null;
    this.save();
  }

  /** 取消待执行的自动保存计时器，不标记 disposed。 */
  cancel(): void {
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }

  dispose(): void {
    this.disposed = true;
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }
}

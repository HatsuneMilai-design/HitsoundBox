// 本机缓存生命周期（2026-10-17）：返回编辑器恢复最后打开的谱面，未保存修改也可仅留本机。
// 最近打开的一份即使已同步云端也保留；其它已同步记录仍回收，未同步草稿不删。
// 「保存」写快照／显式上传；替换为收到的地图或公开讨论图时，放弃仍退回旧快照。
// - 自动缓存删到完全空白（2026-10-09 修）：从没保存过 → 整份删掉；保存过 → 照常写空白草稿（快照不动）。
//   原先空白时直接跳过写入，本机停在删光前的状态，刷新会被当成「没存到云端的内容」恢复出来。
// 纯逻辑可单测（tests/editor/localCache.test.ts）。

import type { EditorProjectStore, ProjectAssetStore, ProjectCacheSummary, StoredProject, AutosaveScheduler } from './localStore';
import type { EditorHistory } from '../history/history';
import { deleteMidiTracksByPrefix, listMidiTrackKeys, restoreProjectMidiSnapshot } from '../midi/midiStore';

/** 命令落定后再读 dirty：模型事件发生于 command.do 内，首次编辑时 dirty 尚未设置。 */
export function watchHistoryCache(history: EditorHistory, autosave: AutosaveScheduler): () => void {
  return history.subscribe(() => { if (history.dirty) autosave.trigger(); });
}

/** 已存进云端且之后没再改动。 */
export function isCloudSynced(p: Pick<ProjectCacheSummary, 'cloudSyncedAt' | 'updatedAt'>): boolean {
  return p.cloudSyncedAt !== undefined && p.cloudSyncedAt >= p.updatedAt;
}

export interface LocalCachePlan {
  /** 要清掉的其它已同步记录 id；最近打开的一份保留。 */
  purge: string[];
  /** 要恢复的记录：优先最后打开指针，指针失效时取最新记录。 */
  restore: ProjectCacheSummary | null;
  /** 被清掉的里最近的一份，且比要恢复的还新（提示用户「上次存到云端的在历史记录里」）；否则 null。 */
  lastPurged: ProjectCacheSummary | null;
}

export function planLocalCacheStartup(all: readonly ProjectCacheSummary[], lastOpenedId?: string, midiProjects: ReadonlySet<string> = new Set()): LocalCachePlan {
  const byNewest = (a: ProjectCacheSummary, b: ProjectCacheSummary) => b.updatedAt - a.updatedAt;
  const restore = all.find(project => project.id === lastOpenedId) ?? [...all].sort(byNewest)[0] ?? null;
  const synced = all.filter(project => isCloudSynced(project) && project.id !== restore?.id && !midiProjects.has(project.id)).sort(byNewest);
  const newestSynced = synced[0] ?? null;
  const lastPurged = newestSynced && (!restore || newestSynced.updatedAt > restore.updatedAt) ? newestSynced : null;
  return { purge: synced.map((p) => p.id), restore, lastPurged };
}

/** 启动：只清其它已同步记录，保留最后打开的谱面及其资产、快照。 */
export async function startupLocalCache(
  store: EditorProjectStore,
  assets: ProjectAssetStore,
): Promise<{ restored: StoredProject | null; lastPurged: ProjectCacheSummary | null; unsaved: boolean }> {
  const [all, last] = await Promise.all([store.cacheSummaries(), store.lastOpenedId()]);
  // MIDI 单独写库，工程的同步时间无法证明本机音轨已上传。读库失败时也要保留本机副本。
  const keys = all.some(isCloudSynced) ? await listMidiTrackKeys().catch(() => null) : [];
  const midiProjects = new Set(keys ? keys.map(key => key.slice(0, key.lastIndexOf(':'))) : all.map(p => p.id));
  const plan = planLocalCacheStartup(all, last, midiProjects);
  for (const id of plan.purge) {
    try { await store.delete(id); } catch { continue; }
    await assets.deleteAllFor(id).catch(() => {});
  }
  const restored = plan.restore ? await store.load(plan.restore.id) : null;
  const unsaved = restored !== null && !isCloudSynced(restored) && restored.unsavedChanges !== false && restored.updatedAt !== await store.snapshotTime(restored.id);
  return { restored, lastPurged: plan.lastPurged, unsaved };
}

/** 没有任何可恢复的内容：没有物件、红绿线、音频、内嵌音效、谱面音效、背景、视频，也不是谱面集。 */
export function isBlankProject(p: StoredProject): boolean {
  const b = p.beatmap;
  return (
    b.hitObjects.length === 0 &&
    b.timingPoints.length === 0 &&
    !p.audioRef &&
    p.embeddedSamples.length === 0 &&
    (p.extraFiles?.length ?? 0) === 0 &&
    Object.keys(b.sampleFiles ?? {}).length === 0 &&
    !b.events.background &&
    b.events.videos.length === 0 &&
    !p.difficultySet
  );
}

/** 自动缓存写入：删到完全空白且从没保存过（没有快照）→ 记录 + 资产 + 快照整份删掉（'dropped'）；否则写入（'saved'）。 */
export async function writeLocalCache(
  store: EditorProjectStore,
  assets: ProjectAssetStore,
  record: StoredProject,
): Promise<'saved' | 'dropped'> {
  if (isBlankProject(record)) {
    const snap = await store.loadSnapshot(record.id);
    if ((!snap || snap.neverSaved) &&
        !(await listMidiTrackKeys().then(keys => keys.some(key => key.startsWith(record.id + ':')), () => true))) {
      await store.delete(record.id);
      await assets.deleteAllFor(record.id);
      return 'dropped';
    }
  }
  await store.save(record);
  return 'saved';
}

/** 离开时「不保存」：有快照 → 记录与资产一同退回快照；没有 → 记录与资产整份删掉。 */
export async function discardToSnapshot(
  store: EditorProjectStore,
  assets: ProjectAssetStore,
  id: string,
): Promise<'reverted' | 'deleted'> {
  const snap = await store.loadSnapshot(id);
  if (snap && !snap.neverSaved) {
    const snapAssets = await store.loadSnapshotAssets(id);
    if (snapAssets) {
      if (snapAssets.midiTracks) {
        await restoreProjectMidiSnapshot(
          id,
          snapAssets.midiTracks,
          snapAssets.midiSamples ?? [],
          (remapped) => store.replaceWithAssets(snap, { ...snapAssets, ...remapped }),
        );
      } else {
        await store.replaceWithAssets(snap, snapAssets);
      }
    } else {
      await store.save(snap);
    }
    return 'reverted';
  }
  await store.delete(id);
  await assets.deleteAllFor(id);
  await deleteMidiTracksByPrefix(id).catch(() => {});
  return 'deleted';
}

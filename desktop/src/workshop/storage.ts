import { openDB } from 'idb';
import { parseRecipe, type Patch } from './model';
import { parseSampleOrigin, type SampleOrigin } from './drumSources';
import { MAX_WORKSPACE_SAMPLE_BYTES, MAX_WORKSPACE_TRACKS, validTrackId, validTrackNote } from './workspace';
export interface SampleAsset { name: string; blob: Blob; origin?: SampleOrigin }
export interface Draft { patch: Patch; sample: SampleAsset | null }
export interface WorkspaceDraftTrack extends Draft { id: string; note: number; included: boolean }
export interface WorkspaceDraft { version: 2; name: string; activeId: string; tracks: WorkspaceDraftTrack[] }
type LocalWorkspaceDraft = WorkspaceDraft & { revision: number };
export class WorkspaceDraftConflictError extends Error {
  constructor() {
    super('其他标签页已更新工坊草稿。当前修改仅保留在本页，请先导出工程，再刷新载入最新草稿。');
    this.name = 'WorkspaceDraftConflictError';
  }
}
const openWorkshopDB = () => openDB('osu-sound-library-workshop', 1, { upgrade(database) { database.createObjectStore('draft'); } });
function parseSample(value: unknown): SampleAsset | null {
  if (value == null) return null;
  if (typeof value !== 'object') throw new Error('工坊本机素材损坏，请重新导入');
  const sample = value as Partial<SampleAsset>;
  if (!(sample.blob instanceof Blob) || sample.blob.size > 20 * 1024 * 1024 || typeof sample.name !== 'string' || sample.name.length > 256) throw new Error('工坊本机素材损坏，请重新导入');
  const origin = parseSampleOrigin(sample.origin);
  if (sample.origin != null && !origin) throw new Error('工坊本机素材来源损坏，请重新导入');
  return { name: sample.name, blob: sample.blob, ...(origin ? { origin } : {}) };
}
function parseDraft(data: unknown): Draft {
  if (!data || typeof data !== 'object') throw new Error('工坊本机草稿格式无效');
  const draft = data as Partial<Draft>;
  return { patch: parseRecipe(JSON.stringify(draft.patch)), sample: parseSample(draft.sample) };
}
/** 先完整校验再返回，不因坏掉的一组而悄悄丢弃其余内容后覆盖草稿。 */
export function parseWorkspaceDraft(value: unknown): WorkspaceDraft {
  if (!value || typeof value !== 'object') throw new Error('工坊本机组合格式无效');
  if (!Object.hasOwn(value, 'version')) {
    const draft = parseDraft(value), id = 'legacy-track';
    return { version: 2, name: '未命名组合', activeId: id, tracks: [{ id, ...draft, note: draft.patch.note, included: true }] };
  }
  const data = value as Partial<WorkspaceDraft>;
  if (data.version !== 2 || typeof data.name !== 'string' || data.name.length > 80 || !validTrackId(data.activeId) || !Array.isArray(data.tracks) || !data.tracks.length || data.tracks.length > MAX_WORKSPACE_TRACKS) throw new Error('工坊本机组合格式无效');
  const ids = new Set<string>(), blobs = new Set<Blob>(); let sampleBytes = 0;
  const tracks = data.tracks.map(entry => {
    if (!entry || !validTrackId(entry.id) || ids.has(entry.id) || !validTrackNote(entry.note) || typeof entry.included !== 'boolean') throw new Error('工坊本机组合格式无效');
    ids.add(entry.id);
    const draft = parseDraft(entry);
    if (draft.sample && !blobs.has(draft.sample.blob)) { blobs.add(draft.sample.blob); sampleBytes += draft.sample.blob.size; }
    return { id: entry.id, ...draft, note: entry.note, included: entry.included };
  });
  if (!ids.has(data.activeId) || sampleBytes > MAX_WORKSPACE_SAMPLE_BYTES) throw new Error('工坊本机组合已损坏或音频超过 128 MiB');
  return { version: 2, name: data.name, activeId: data.activeId, tracks };
}
// 版本只属于本机 current 记录，不随工程文件或云端快照导入。
function draftRevision(data: unknown): number {
  if (data == null) return 0;
  if (typeof data !== 'object') throw new Error('工坊本机草稿格式无效');
  if (!('revision' in data)) return 0;
  const { revision } = data;
  if (typeof revision !== 'number' || !Number.isSafeInteger(revision) || revision < 0) throw new Error('工坊本机草稿版本无效');
  return revision;
}
export async function loadWorkspaceDraft(): Promise<LocalWorkspaceDraft | null> {
  const db = await openWorkshopDB();
  try {
    const data: unknown = await db.get('draft', 'current');
    return data == null ? null : { ...parseWorkspaceDraft(data), revision: draftRevision(data) };
  } finally { db.close(); }
}
export async function saveWorkspaceDraft(draft: WorkspaceDraft, baseRevision = draftRevision(draft)): Promise<number> {
  const clean = parseWorkspaceDraft(draft);
  const db = await openWorkshopDB();
  try {
    const tx = db.transaction('draft', 'readwrite');
    try {
      const current = draftRevision(await tx.store.get('current'));
      if (current !== baseRevision) throw new WorkspaceDraftConflictError();
      if (current === Number.MAX_SAFE_INTEGER) throw new Error('工坊本机草稿版本已达上限');
      const revision = current + 1;
      await tx.store.put({ ...clean, revision }, 'current');
      await tx.done;
      return revision;
    } catch (error) {
      // 请求失败时 tx.done 也会拒绝，保留原始错误交给离开守卫。
      await tx.done.catch(() => {});
      throw error;
    }
  } finally { db.close(); }
}
/** 旧单音效调用方仍能读取组合中当前所选的一组。 */
export async function loadDraft(): Promise<Draft | null> {
  const db = await openWorkshopDB();
  try {
    const data = await db.get('draft', 'current') as Draft | WorkspaceDraft | undefined;
    if (!data) return null;
    if (Object.hasOwn(data, 'version')) { const workspace = parseWorkspaceDraft(data), track = workspace.tracks.find(entry => entry.id === workspace.activeId)!; return { patch: track.patch, sample: track.sample }; }
    return parseDraft(data);
  } finally { db.close(); }
}
export async function saveDraft(draft: Draft, baseRevision = 0): Promise<number> {
  return saveWorkspaceDraft(parseWorkspaceDraft(draft), baseRevision);
}
// 在串行队列执行时才取基准，不能在 schedule 时捕获未提交的版本。
function orderedSave<T>(save: (draft: T, baseRevision: number) => Promise<number>, baseRevision: number) {
  return async (draft: T) => { baseRevision = await save(draft, baseRevision); };
}
/** 同一页面的自动缓存串行落盘；失败可重试，较旧写入不覆盖较新草稿。 */
class OrderedDraftWriter<T> {
  private pending: T | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private queue: Promise<void> = Promise.resolve();
  private sequence = 0;
  private conflict: WorkspaceDraftConflictError | null = null;
  private writing = 0;
  get dirty(): boolean { return !!this.pending || this.writing > 0; }
  private write: (draft: T) => Promise<void>;
  private report: (error: unknown | null) => void;
  constructor(write: (draft: T) => Promise<void>, report: (error: unknown | null) => void) { this.write = write; this.report = report; }
  schedule(draft: T): void {
    this.pending = draft; this.sequence++;
    if (this.conflict) return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => { void this.flush().catch(() => {}); }, 400);
  }
  flush(): Promise<void> {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (!this.pending || this.conflict) return this.queue;
    const draft = this.pending, sequence = this.sequence; this.pending = null;
    this.writing++;
    const task = this.queue.catch(() => {}).then(() => {
      if (this.conflict) throw this.conflict;
      return this.write(draft);
    });
    this.queue = task;
    void task.then(() => { this.writing--; this.report(null); }, error => {
      this.writing--;
      if (this.sequence === sequence && !this.pending) this.pending = draft;
      if (this.conflict) return;
      if (error instanceof WorkspaceDraftConflictError) this.conflict = error;
      this.report(error);
    });
    return task;
  }
}
export class DraftWriter extends OrderedDraftWriter<Draft> {
  constructor(write?: (draft: Draft) => Promise<void>, report: (error: unknown | null) => void = () => {}, baseRevision = 0) {
    super(write ?? orderedSave(saveDraft, baseRevision), report);
  }
}
export class WorkspaceDraftWriter extends OrderedDraftWriter<WorkspaceDraft> {
  constructor(write?: (draft: WorkspaceDraft) => Promise<void>, report: (error: unknown | null) => void = () => {}, baseRevision = 0) {
    super(write ?? orderedSave(saveWorkspaceDraft, baseRevision), report);
  }
}
/** 离开前反复 flush，直到写入队列与待写快照都清空；写入失败向上抛出，交给调用方阻止离开。 */
export async function flushUntilClean(writer: { readonly dirty: boolean; flush: () => Promise<void> }): Promise<void> {
  // 用户在等待期间持续编辑时给有限次机会，避免离开守卫无限等待；仍未清空则走“未成功保存”确认。
  for (let attempt = 0; attempt < 10 && writer.dirty; attempt++) await writer.flush();
  if (writer.dirty) throw new Error('工坊草稿持续写入中，未能确认落盘');
}
export interface SavedRecipe { id: string; patch: Patch }
const KEY = 'osl-workshop-recipes-v1';
export function loadRecipes(storage: Pick<Storage, 'getItem'> = localStorage): SavedRecipe[] {
  const raw = storage.getItem(KEY);
  if (!raw) return [];
  if (raw.length > 1024 * 1024) throw new Error('本机配方记录过大，请先备份');
  const entries: unknown = JSON.parse(raw);
  if (!Array.isArray(entries) || entries.length > 20) throw new Error('本机配方记录格式无效');
  return entries.map(entry => {
    if (!entry || typeof entry.id !== 'string') throw new Error('本机配方记录格式无效');
    return { id: entry.id, patch: parseRecipe(JSON.stringify(entry.patch)) };
  });
}
export function storeRecipe(patch: Patch, storage: Pick<Storage, 'getItem' | 'setItem'> = localStorage): SavedRecipe[] {
  const recipes = loadRecipes(storage), existing = recipes.findIndex(recipe => recipe.patch.name === patch.name);
  if (existing >= 0) recipes.splice(existing, 1);
  if (recipes.length >= 20) throw new Error('已保存 20 份配方，请先删除一份，或导出 JSON 备份');
  recipes.unshift({ id: crypto.randomUUID(), patch: parseRecipe(JSON.stringify(patch)) });
  storage.setItem(KEY, JSON.stringify(recipes)); return recipes;
}
export function deleteRecipe(id: string, storage: Pick<Storage, 'getItem' | 'setItem'> = localStorage): SavedRecipe[] {
  const recipes = loadRecipes(storage).filter(recipe => recipe.id !== id);
  storage.setItem(KEY, JSON.stringify(recipes)); return recipes;
}

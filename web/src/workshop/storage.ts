import { openDB } from 'idb';
import { parseRecipe, type Patch } from './model';
import { parseSampleOrigin, type SampleOrigin } from './drumSources';
import { MAX_WORKSPACE_SAMPLE_BYTES, MAX_WORKSPACE_TRACKS, validTrackId, validTrackNote } from './workspace';
export interface SampleAsset { name: string; blob: Blob; origin?: SampleOrigin }
export interface Draft { patch: Patch; sample: SampleAsset | null }
export interface WorkspaceDraftTrack extends Draft { id: string; note: number; included: boolean }
export interface WorkspaceDraft { version: 2; name: string; activeId: string; tracks: WorkspaceDraftTrack[] }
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
export async function loadWorkspaceDraft(): Promise<WorkspaceDraft | null> {
  const db = await openWorkshopDB();
  try {
    const data: unknown = await db.get('draft', 'current');
    return data == null ? null : parseWorkspaceDraft(data);
  } finally { db.close(); }
}
export async function saveWorkspaceDraft(draft: WorkspaceDraft): Promise<void> {
  const clean = parseWorkspaceDraft(draft);
  const db = await openWorkshopDB();
  try { await db.put('draft', clean, 'current'); } finally { db.close(); }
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
export async function saveDraft(draft: Draft): Promise<void> {
  const db = await openWorkshopDB();
  try { await db.put('draft', draft, 'current'); } finally { db.close(); }
}
/** 同一页面的自动缓存串行落盘；失败可重试，较旧写入不覆盖较新草稿。 */
class OrderedDraftWriter<T> {
  private pending: T | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private queue: Promise<void> = Promise.resolve();
  private revision = 0;
  private writing = 0;
  get dirty(): boolean { return !!this.pending || this.writing > 0; }
  private write: (draft: T) => Promise<void>;
  private report: (error: unknown | null) => void;
  constructor(write: (draft: T) => Promise<void>, report: (error: unknown | null) => void) { this.write = write; this.report = report; }
  schedule(draft: T): void {
    this.pending = draft; this.revision++;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => { void this.flush().catch(() => {}); }, 400);
  }
  flush(): Promise<void> {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (!this.pending) return this.queue;
    const draft = this.pending, revision = this.revision; this.pending = null;
    this.writing++;
    const task = this.queue.catch(() => {}).then(() => this.write(draft));
    this.queue = task;
    void task.then(() => { this.writing--; this.report(null); }, error => { this.writing--; if (this.revision === revision && !this.pending) this.pending = draft; this.report(error); });
    return task;
  }
}
export class DraftWriter extends OrderedDraftWriter<Draft> {
  constructor(write = saveDraft, report: (error: unknown | null) => void = () => {}) { super(write, report); }
}
export class WorkspaceDraftWriter extends OrderedDraftWriter<WorkspaceDraft> {
  constructor(write = saveWorkspaceDraft, report: (error: unknown | null) => void = () => {}) { super(write, report); }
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

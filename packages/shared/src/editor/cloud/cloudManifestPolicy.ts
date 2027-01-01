// 云端打包、恢复、跨玩家接收和后端保存/发送共用的资源边界。
// 按引用展开计费：SHA 去重只节省下载/存储，不减少解析和落盘成本。
import type { CloudSaveMeta } from './cloudApi';

export const CLOUD_MAX_BLOB_BYTES = 50 * 1024 * 1024;
export const CLOUD_MAX_THUMBNAIL_BYTES = 512 * 1024;
export const CLOUD_MAX_EXPANDED_BYTES = 1024 * 1024 * 1024;
export const CLOUD_MAX_JSON_BYTES = 100 * 1024 * 1024;
// 清单要由 Worker 解析；单独限制它，避免用媒体 blob 的 50 MiB 配额解析 JSON。
export const CLOUD_MAX_MANIFEST_BYTES = 8 * 1024 * 1024;
export const CLOUD_MAX_REFS = 5000;
export const CLOUD_MAX_BLOBS = 1000;
const SHA = /^[a-f0-9]{64}$/;
const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
function invalid(): never { throw new Error('云端记录格式不对'); }
function overBudget(): never { throw Object.assign(new Error('地图超过安全加载限制，请减少附带文件或难度后重试'), { status: 413 }); }

/** 累计所有 JSON 节点（包括未知字段），限制深度和小元素数组的内存放大。 */
export class CloudJsonBudget {
  private remaining = 2_000_000;
  consume(value: unknown): void {
    const visit = (item: unknown, depth: number): void => {
      if (--this.remaining < 0 || depth > 64) overBudget();
      if (Array.isArray(item)) {
        if (item.length > this.remaining) overBudget();
        for (const child of item) visit(child, depth + 1);
      } else if (item && typeof item === 'object') {
        for (const key in item) if (Object.hasOwn(item, key)) visit((item as Record<string, unknown>)[key], depth + 1);
      }
    };
    visit(value, 0);
  }
}

/** 解析前限制结构复杂度；字符串内的括号/转义不计。JSON 语法仍交给 JSON.parse。 */
export function validateCloudJsonText(text: string): void {
  let quoted = false;
  let escaped = false;
  let depth = 0;
  let tokens = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (escaped) escaped = false;
      else if (c === '\\') escaped = true;
      else if (c === '"') quoted = false;
    } else if (c === '"') quoted = true;
    else if (c === '{' || c === '[') { if (++depth > 64 || ++tokens > 2_000_000) overBudget(); }
    else if (c === '}' || c === ']') depth--;
    else if ((c === ',' || c === ':') && ++tokens > 2_000_000) overBudget();
  }
}

export function parseCloudJson(text: string): unknown {
  validateCloudJsonText(text);
  return JSON.parse(text) as unknown;
}

interface Ref { sha: string; json: boolean; maxBytes: number }
function references(value: unknown): Ref[] {
  if (!object(value) || value.v !== 1 || !object(value.project) || typeof value.project.id !== 'string' || !object(value.project.beatmap)) invalid();
  const refs: Ref[] = [];
  const add = (r: unknown, json: boolean, maxBytes = CLOUD_MAX_BLOB_BYTES) => {
    if (!object(r) || typeof r.sha !== 'string' || !SHA.test(r.sha)) invalid();
    if (refs.length >= CLOUD_MAX_REFS) overBudget();
    refs.push({ sha: r.sha, json, maxBytes });
  };
  const named = (r: unknown, maxBytes?: number) => {
    if (!object(r) || typeof r.filename !== 'string') invalid();
    add(r, false, maxBytes);
  };
  for (const key of ['audio', 'background']) if (value[key] !== null) named(value[key]);
  if (value.thumbnail != null) named(value.thumbnail, CLOUD_MAX_THUMBNAIL_BYTES);
  for (const key of ['backgroundFiles', 'embeddedSamples', 'extraFiles']) {
    if (key === 'extraFiles' && value[key] === undefined) continue;
    const rows = value[key];
    if (!Array.isArray(rows)) invalid();
    if (rows.length > CLOUD_MAX_REFS) overBudget();
    for (const row of rows) named(row);
  }
  const set = value.project.difficultySet;
  const ids = new Set<string>();
  let current: string | undefined;
  if (set !== null && set !== undefined) {
    if (!object(set) || typeof set.currentId !== 'string' || !Array.isArray(set.entries)) invalid();
    if (set.entries.length > 1000) overBudget();
    current = set.currentId;
    for (const e of set.entries) {
      if (!object(e) || typeof e.id !== 'string' || ids.has(e.id) || typeof e.filename !== 'string' || typeof e.version !== 'string' || !Number.isFinite(e.mode) || !Number.isFinite(e.objectCount)) invalid();
      if (e.stars !== undefined && e.stars !== null && (typeof e.stars !== 'number' || !Number.isFinite(e.stars))) invalid();
      ids.add(e.id);
    }
    if (!ids.has(current)) invalid();
  }
  if (!Array.isArray(value.difficulties)) invalid();
  if (value.difficulties.length > 1000) overBudget();
  const storedIds = new Set<string>();
  for (const d of value.difficulties) {
    if (!object(d) || typeof d.id !== 'string' || !ids.has(d.id) || d.id === current || storedIds.has(d.id)) invalid();
    storedIds.add(d.id);
    add(d, true);
  }
  if (value.midi !== undefined) {
    const midi = value.midi;
    if (!object(midi) || !Array.isArray(midi.tracks) || !midi.tracks.length || !Array.isArray(midi.samples)) invalid();
    const tracks = new Set<string>(), samples = new Set<string>();
    const clean = (v: unknown, max: number): v is string =>
      typeof v === 'string' && !!v.trim() && v.length <= max && !/[\r\n]/.test(v);
    if (!clean(value.project.id, 256) || value.project.id.includes(':')) invalid();
    for (const track of midi.tracks) {
      if (!object(track) || !clean(track.id, 256) || track.id.includes(':') || tracks.has(track.id) ||
        (ids.size ? !ids.has(track.id) : track.id !== 'main')) invalid();
      tracks.add(track.id);
      add(track, true);
    }
    if (midi.samples.length > tracks.size * 16) invalid();
    for (const sample of midi.samples) {
      if (!object(sample) || typeof sample.id !== 'string' || !/^[a-zA-Z0-9_-]{1,80}$/.test(sample.id) ||
        samples.has(sample.id) || !clean(sample.name, 64) || !clean(sample.mime, 128)) invalid();
      samples.add(sample.id);
      add(sample, false, 20 * 1024 * 1024);
    }
  }
  return refs;
}

export function validateCloudManifest(value: unknown): void {
  new CloudJsonBudget().consume(value);
  references(value);
}

// 旧版本允许中间难度没有资产。恢复旧清单时仍可取回现有数据，但创建新版本必须完整。
export function validateCloudManifestForSave(value: unknown): void {
  validateCloudManifest(value);
  if (!object(value) || !object(value.project)) invalid();
  const project = value.project;
  if (project.audioRef != null && (!object(project.audioRef) || !object(value.audio) ||
    typeof project.audioRef.filename !== 'string' || project.audioRef.filename !== value.audio.filename)) invalid();
  for (const field of ['embeddedSamples', 'extraFiles']) {
    const declared = project[field];
    if (declared === undefined) continue;
    if (!Array.isArray(declared)) invalid();
    const names = new Set((value[field] as { filename: string }[] | undefined)?.map(ref => ref.filename));
    for (const name of declared) if (typeof name !== 'string' || !names.has(name)) invalid();
  }
  const set = project.difficultySet;
  if (object(set) && Array.isArray(set.entries) && (value.difficulties as unknown[]).length !== set.entries.length - 1) invalid();
}

export function cloudManifestReferences(value: unknown): string[] {
  return references(value).map((r) => r.sha);
}

/** 从已经过清单校验的内容提取摘要。老谱面可以没有 Unicode 和部分 metadata 字段。 */
export function extractCloudSaveMeta(manifest: unknown): CloudSaveMeta {
  const value = object(manifest) ? manifest : {};
  const project = object(value.project) ? value.project : {};
  const beatmap = object(project.beatmap) ? project.beatmap : {};
  const metadata = object(beatmap.metadata) ? beatmap.metadata : {};
  const trimmed = (field: string) => typeof metadata[field] === 'string' ? metadata[field].trim() : undefined;
  const sha = (ref: unknown) => object(ref) && typeof ref.sha === 'string' && SHA.test(ref.sha) ? ref.sha : null;
  const set = project.difficultySet;
  const difficultyCount = (object(set) && Array.isArray(set.entries) ? set.entries.length : 0) || 1;
  const backgroundFiles = Array.isArray(value.backgroundFiles) ? value.backgroundFiles : [];
  const backgrounds = new Set<string>();
  for (const ref of [value.background, ...backgroundFiles]) {
    if (object(ref) && typeof ref.filename === 'string') backgrounds.add(ref.filename.toLowerCase());
  }
  const titleUnicode = trimmed('titleUnicode');
  const artistUnicode = trimmed('artistUnicode');
  const midi = object(value.midi) ? value.midi : {};
  const fileCount = difficultyCount + (Array.isArray(midi.tracks) ? midi.tracks.length : 0)
    + (Array.isArray(midi.samples) ? midi.samples.length : 0) + (value.audio ? 1 : 0) + backgrounds.size
    + (Array.isArray(value.embeddedSamples) ? value.embeddedSamples.length : 0)
    + (Array.isArray(value.extraFiles) ? value.extraFiles.length : 0);
  return {
    title: trimmed('title') ?? '',
    ...(titleUnicode === undefined ? {} : { titleUnicode }),
    artist: trimmed('artist') ?? '',
    ...(artistUnicode === undefined ? {} : { artistUnicode }),
    creator: trimmed('creator') ?? '',
    version: trimmed('version') ?? '',
    difficultyCount,
    fileCount,
    thumbSha: sha(value.thumbnail),
    backgroundSha: sha(value.background) ?? sha(backgroundFiles[0]),
  };
}

/** sizes 必须来自已授权版本的实际 blob 大小，不能相信清单声明或去重后的总量。 */
export function validateCloudBudget(manifest: unknown, manifestSha: string, sizes: ReadonlyMap<string, number>): void {
  validateCloudManifest(manifest);
  if (sizes.size > CLOUD_MAX_BLOBS) overBudget();
  const sizeOf = (sha: string, maxBytes = CLOUD_MAX_BLOB_BYTES) => {
    const size = sizes.get(sha);
    if (!SHA.test(sha) || size === undefined || !Number.isSafeInteger(size) || size < 0) invalid();
    if (size > maxBytes) overBudget();
    return size;
  };
  let expanded = sizeOf(manifestSha, CLOUD_MAX_MANIFEST_BYTES);
  let json = expanded;
  for (const ref of references(manifest)) {
    const size = sizeOf(ref.sha, ref.maxBytes);
    expanded += size;
    if (ref.json) json += size;
    if (expanded > CLOUD_MAX_EXPANDED_BYTES || json > CLOUD_MAX_JSON_BYTES) overBudget();
  }
}

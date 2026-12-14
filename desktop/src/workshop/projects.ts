import { buildStoredZip } from './zip';
import { parseWorkspaceDraft, type WorkspaceDraft } from './storage';
import { parseProjectJson, parseProjectManifest, PROJECT_AUDIO_MAX, PROJECT_MANIFEST_MAX, PROJECT_TOTAL_MAX, PROJECT_ID, PROJECT_SHA, type ProjectManifest } from './projectPolicy';
export interface ProjectRecord { id: string; name: string; manifest: string; size: number; createdAt: number }
export interface ProjectTask { signal: AbortSignal; assertCurrent(): void; fetcher?: typeof fetch; progress?(value: string): void }
export interface PreparedProject { id: string; manifest: ProjectManifest; manifestSha: string; blobs: Map<string, Blob> }
const check = (o: ProjectTask) => { o.signal.throwIfAborted(); o.assertCurrent(); };
const digest = async (bytes: ArrayBuffer | Uint8Array): Promise<string> => [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes as BufferSource))].map(v => v.toString(16).padStart(2, '0')).join('');
export function parseProjectRecord(value: unknown): ProjectRecord {
  const p = value as Partial<ProjectRecord> | null;
  if (!p || typeof p.id !== 'string' || !PROJECT_ID.test(p.id) || typeof p.name !== 'string' || p.name.length > 80 || typeof p.manifest !== 'string' || !PROJECT_SHA.test(p.manifest) || !Number.isSafeInteger(p.size) || p.size! < 1 || !Number.isSafeInteger(p.createdAt) || p.createdAt! < 1) throw new Error('云端工程响应不完整，请刷新工程列表核对保存结果');
  return p as ProjectRecord;
}
async function jsonResponse(response: Response): Promise<Record<string, unknown>> {
  const result = await response.json().catch(() => null) as Record<string, unknown> | null;
  if (!response.ok) throw new Error(typeof result?.error === 'string' ? result.error : `工程请求失败（${response.status}）`);
  if (!result || typeof result !== 'object') throw new Error('工程响应无效，请刷新列表后重试');
  return result;
}
export async function prepareWorkshopProject(draft: WorkspaceDraft, options: { signal?: AbortSignal } = {}): Promise<PreparedProject> {
  options.signal?.throwIfAborted();
  const clean = parseWorkspaceDraft(draft), blobs = new Map<string, Blob>(), seen = new Map<Blob, string>();
  const tracks = [];
  for (const track of clean.tracks) {
    options.signal?.throwIfAborted();
    let sample = null;
    if (track.sample) {
      let sha = seen.get(track.sample.blob);
      if (!sha) { options.signal?.throwIfAborted(); sha = await digest(await track.sample.blob.arrayBuffer()); seen.set(track.sample.blob, sha); blobs.set(sha, track.sample.blob); }
      sample = { sha256: sha, name: track.sample.name, ...(track.sample.origin ? { origin: track.sample.origin } : {}) };
    }
    tracks.push({ id: track.id, patch: track.patch, note: track.note, included: track.included, sample });
  }
  const manifest = parseProjectManifest({ kind: 'osl-workshop-project', version: 1, name: clean.name, activeId: clean.activeId, tracks, assets: [...blobs].map(([sha256, blob]) => ({ sha256, size: blob.size })) });
  const text = JSON.stringify(manifest); parseProjectJson(text);
  const manifestBlob = new Blob([text], { type: 'application/json' }), manifestSha = await digest(await manifestBlob.arrayBuffer()); blobs.set(manifestSha, manifestBlob);
  return { id: crypto.randomUUID(), manifest, manifestSha, blobs };
}
export async function listWorkshopProjects(options: ProjectTask): Promise<ProjectRecord[]> {
  check(options); const data = await jsonResponse(await (options.fetcher ?? fetch)('/api/workshop/projects', { credentials: 'same-origin', signal: options.signal })); check(options);
  if (!Array.isArray(data.projects) || data.projects.length > 100) throw new Error('工程列表格式无效');
  return data.projects.map(parseProjectRecord);
}
/** Prepared ID and bytes stay fixed across uncertain retries; creates immutable snapshots only. */
export async function saveWorkshopProject(project: PreparedProject, options: ProjectTask): Promise<ProjectRecord> {
  const fetcher = options.fetcher ?? fetch; check(options);
  const shas = [...project.blobs.keys()]; options.progress?.('正在核对工程素材…');
  const checked = await jsonResponse(await fetcher('/api/workshop/blobs/check', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ shas }), signal: options.signal })); check(options);
  if (!Array.isArray(checked.missing) || checked.missing.some(s => typeof s !== 'string' || !project.blobs.has(s)) || new Set(checked.missing).size !== checked.missing.length) throw new Error('素材上传列表无效');
  for (const [i, sha] of (checked.missing as string[]).entries()) {
    check(options); options.progress?.(`正在上传工程素材 ${i + 1}/${checked.missing.length}…`);
    await jsonResponse(await fetcher(`/api/workshop/blobs/${sha}`, { method: 'PUT', credentials: 'same-origin', body: project.blobs.get(sha)!, signal: options.signal })); check(options);
  }
  check(options); options.progress?.('正在保存新工程…');
  const data = await jsonResponse(await fetcher('/api/workshop/projects', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: project.id, manifest: project.manifestSha, blobs: shas }), signal: options.signal })); check(options);
  const result = parseProjectRecord(data.project);
  if (result.id !== project.id || result.manifest !== project.manifestSha) throw new Error('工程保存响应不匹配，请刷新列表核对');
  return result;
}
async function boundedBytes(response: Response, max: number): Promise<Uint8Array> {
  if (!response.ok) { await jsonResponse(response); throw new Error('工程素材读取失败'); }
  if (Number(response.headers.get('Content-Length')) > max) throw new Error('工程素材过大');
  const reader = response.body?.getReader(); if (!reader) throw new Error('工程素材为空');
  const parts: Uint8Array[] = []; let length = 0;
  try { while (true) { const part = await reader.read(); if (part.done) break; length += part.value.length; if (length > max) { await reader.cancel(); throw new Error('工程素材过大'); } parts.push(part.value); } } finally { reader.releaseLock(); }
  const result = new Uint8Array(length); let at = 0; for (const part of parts) { result.set(part, at); at += part.length; } return result;
}
function manifestDraft(manifest: ProjectManifest, audio: Map<string, Blob>): WorkspaceDraft {
  return parseWorkspaceDraft({ version: 2, name: manifest.name, activeId: manifest.activeId, tracks: manifest.tracks.map(track => ({ ...track, sample: track.sample ? { name: track.sample.name, blob: audio.get(track.sample.sha256), ...(track.sample.origin ? { origin: track.sample.origin } : {}) } : null })) });
}
export async function openWorkshopProject(id: string, options: ProjectTask): Promise<WorkspaceDraft> {
  if (!PROJECT_ID.test(id)) throw new Error('工程标识无效'); const fetcher = options.fetcher ?? fetch; check(options);
  const data = await jsonResponse(await fetcher(`/api/workshop/projects/${id}`, { credentials: 'same-origin', signal: options.signal })); check(options);
  const project = parseProjectRecord(data.project); if (project.id !== id || !Array.isArray(data.blobs)) throw new Error('工程响应无效');
  const raw = await boundedBytes(await fetcher(`/api/workshop/blobs/${project.manifest}`, { credentials: 'same-origin', signal: options.signal }), PROJECT_MANIFEST_MAX); check(options);
  if (await digest(raw) !== project.manifest) throw new Error('工程清单校验失败');
  const manifest = parseProjectJson(new TextDecoder().decode(raw)), expected = new Set([project.manifest, ...manifest.assets.map(a => a.sha256)]);
  if (expected.size !== data.blobs.length || new Set(data.blobs).size !== data.blobs.length || data.blobs.some(s => typeof s !== 'string' || !expected.has(s))) throw new Error('工程素材清单不匹配');
  const audio = new Map<string, Blob>();
  for (const [index, asset] of manifest.assets.entries()) {
    check(options); options.progress?.(`正在读取工程素材 ${index + 1}/${manifest.assets.length}…`);
    const bytes = await boundedBytes(await fetcher(`/api/workshop/blobs/${asset.sha256}`, { credentials: 'same-origin', signal: options.signal }), PROJECT_AUDIO_MAX); check(options);
    if (bytes.length !== asset.size || await digest(bytes) !== asset.sha256) throw new Error('工程原始素材校验失败');
    audio.set(asset.sha256, new Blob([new Uint8Array(bytes)]));
  }
  check(options); return manifestDraft(manifest, audio);
}
export async function deleteWorkshopProject(id: string, options: ProjectTask): Promise<void> {
  check(options); if (!PROJECT_ID.test(id)) throw new Error('工程标识无效');
  const result = await jsonResponse(await (options.fetcher ?? fetch)(`/api/workshop/projects/${id}`, { method: 'DELETE', credentials: 'same-origin', signal: options.signal })); check(options);
  if (result.ok !== true) throw new Error('删除结果未确认，请刷新工程列表');
}
export async function buildWorkshopProjectFile(draft: WorkspaceDraft, options: { signal?: AbortSignal } = {}): Promise<{ blob: Blob; filename: string }> {
  options.signal?.throwIfAborted();
  const project = await prepareWorkshopProject(draft, options);
  options.signal?.throwIfAborted();
  const files: { name: string; data: Blob | Uint8Array }[] = [
    { name: 'project.json', data: new TextEncoder().encode(JSON.stringify(project.manifest)) },
  ];
  for (const asset of project.manifest.assets) files.push({ name: `audio/${asset.sha256}`, data: project.blobs.get(asset.sha256)! });
  const safeBase = Array.from(draft.name || '音效工坊工程', (ch) =>
    ch.charCodeAt(0) < 32 || '<>:"/\\|?*'.includes(ch) ? '_' : ch,
  ).join('').slice(0, 80);
  const filename = `${safeBase}.workshop.zip`;
  const blob = await buildStoredZip(files, { signal: options.signal });
  options.signal?.throwIfAborted();
  return { blob, filename };
}
/** Only stored ZIP entries are accepted: project backups need no decompressor or executable paths. */
export async function readWorkshopProjectFile(file: Blob, options: { signal?: AbortSignal } = {}): Promise<WorkspaceDraft> {
  options.signal?.throwIfAborted();
  if (file.size > PROJECT_TOTAL_MAX + PROJECT_MANIFEST_MAX + 65536) throw new Error('工程文件超过128 MiB素材上限');
  const bytes = new Uint8Array(await file.arrayBuffer());
  options.signal?.throwIfAborted();
  const view = new DataView(bytes.buffer), files = new Map<string, Uint8Array>();
  const bad = (): never => { throw new Error('工程文件格式无效；只支持本站导出的未压缩工坊工程 ZIP'); };
  let end = -1; for (let p = bytes.length - 22; p >= Math.max(0, bytes.length - 65557); p--) if (view.getUint32(p, true) === 0x06054b50 && p + 22 + view.getUint16(p + 20, true) === bytes.length) { end = p; break; }
  if (end < 0 || view.getUint16(end + 4, true) || view.getUint16(end + 6, true)) return bad();
  const count = view.getUint16(end + 10, true), centralSize = view.getUint32(end + 12, true), central = view.getUint32(end + 16, true);
  if (count < 1 || count > 17 || count !== view.getUint16(end + 8, true) || central + centralSize !== end) return bad();
  let cursor = central, total = 0; const ranges: [number, number][] = [];
  for (let i = 0; i < count; i++) {
    if (cursor + 46 > end || view.getUint32(cursor, true) !== 0x02014b50) return bad();
    const flags = view.getUint16(cursor + 8, true), method = view.getUint16(cursor + 10, true), size = view.getUint32(cursor + 24, true), packed = view.getUint32(cursor + 20, true), names = view.getUint16(cursor + 28, true), extra = view.getUint16(cursor + 30, true), comment = view.getUint16(cursor + 32, true), local = view.getUint32(cursor + 42, true);
    // 0x0008 = data descriptor（流式写入时本地头大小为 0），0x0800 = UTF-8 名称。
    if (method !== 0 || (flags & ~0x0808) || packed !== size || cursor + 46 + names + extra + comment > end || local + 30 > central) return bad();
    let name: string;
    try { name = new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(cursor + 46, cursor + 46 + names)); }
    catch { return bad(); }
    if (files.has(name) || !(name === 'project.json' || /^audio\/[0-9a-f]{64}$/.test(name)) || size > (name === 'project.json' ? PROJECT_MANIFEST_MAX : PROJECT_AUDIO_MAX) || size < 1 || view.getUint32(local, true) !== 0x04034b50 || view.getUint16(local + 6, true) !== flags || view.getUint16(local + 8, true) !== method) return bad();
    if (!(flags & 0x0008) && (view.getUint32(local + 18, true) !== size || view.getUint32(local + 22, true) !== size)) return bad();
    const localNames = view.getUint16(local + 26, true), localExtra = view.getUint16(local + 28, true), data = local + 30 + localNames + localExtra, last = data + size;
    if (last > central || new TextDecoder().decode(bytes.subarray(local + 30, local + 30 + localNames)) !== name || ranges.some(([a, b]) => local < b && last > a)) return bad();
    ranges.push([local, last]); total += size; if (total > PROJECT_TOTAL_MAX + PROJECT_MANIFEST_MAX) return bad(); files.set(name, bytes.subarray(data, last)); cursor += 46 + names + extra + comment;
  }
  if (cursor !== end || !files.has('project.json')) return bad();
  const manifest = parseProjectJson(new TextDecoder().decode(files.get('project.json')!)); if (files.size !== manifest.assets.length + 1) return bad();
  const audio = new Map<string, Blob>();
  for (const asset of manifest.assets) {
    options.signal?.throwIfAborted();
    const content = files.get(`audio/${asset.sha256}`);
    if (!content || content.length !== asset.size || await digest(content) !== asset.sha256) return bad();
    audio.set(asset.sha256, new Blob([new Uint8Array(content)]));
  }
  return manifestDraft(manifest, audio);
}

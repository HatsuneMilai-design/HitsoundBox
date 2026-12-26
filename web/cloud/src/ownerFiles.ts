/**
 * 库主文件维护：单文件替换 / 删除 / 重命名 / 追加，以及批量目录整理。
 *
 * 复用后台的 adminFileCow：复制当前完整清单到新的不可变 revision 目录，
 * 再 CAS 切换 active_prefix，批准的旧快照保持原样。只允许原库主操作
 * 已批准的非系统、非转载库；转载 / 审核模式 = all 时仍走整库发版审核。
 */
import { getLibrary, queryOne } from './db';
import { errorResponse, json, requireWriter } from './guards';
import { maintainLibraryFile } from './adminFileCow';
import { readBoundedBody } from './bodyLimit';
import { AUDIO_RE } from './zipGuard';
import { audioFileProblem, probeAudioDuration } from './audioProbe';
import { allowedFormats, getSetting } from './settings';
import type { Env } from './env';

const MAX_BYTES = 32 * 1024 * 1024;
const fail = (status: number, message: string) => Object.assign(new Error(message), { status });

function safeRel(raw: unknown): string | null {
  if (typeof raw !== 'string' || !raw || raw.length > 512 || raw.includes('\u0000') || raw.includes('\\') || raw.startsWith('/')) return null;
  const segments = raw.split('/');
  if (segments.some((segment) => !segment || segment === '.' || segment === '..' || [...segment].some((char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127))) return null;
  return segments.join('/');
}

function safeFilename(raw: string, formats?: readonly string[]): string | null {
  // eslint-disable-next-line no-control-regex -- intentionally strips ASCII control characters from uploaded filenames
  const name = raw.replace(/[\\/]/g, '_').replace(/[\u0000-\u001f\u007f]/g, '').trim();
  if (!name || name.length > 256) return null;
  if (!AUDIO_RE.test(name)) return null;
  if (formats && !formats.includes(extOf(name))) return null;
  return name;
}

const extOf = (path: string) => (path.split('.').pop() ?? '').toLowerCase();

async function readForm(request: Request): Promise<FormData> {
  const bytes = await readBoundedBody(request, MAX_BYTES + 64 * 1024, '上传请求超过 32MB');
  return new Response(bytes, { headers: { 'Content-Type': request.headers.get('Content-Type') ?? '' } }).formData();
}

async function bodyJson(request: Request): Promise<any> {
  try {
    return JSON.parse(new TextDecoder().decode(await readBoundedBody(request, 64 * 1024, '请求内容过大')));
  } catch {
    throw fail(400, '请求内容不合法');
  }
}

type OwnerAccess = { res: Response } | { user: any; library: any };

async function ownerLibrary(request: Request, env: Env, id: string): Promise<OwnerAccess> {
  const a = await requireWriter(request, env);
  if ('res' in a) return { res: a.res } as const;
  const numId = Number(id);
  const library = Number.isSafeInteger(numId) && numId > 0 ? await getLibrary(env.DB, numId) : null;
  if (!library || library.owner_id !== a.user.id || library.is_system) {
    return { res: json({ error: '音效库不存在' }, 404) } as const;
  }
  if (library.source_type === 'reupload') {
    throw fail(409, '转载库请发新版本走审核，单文件维护只对原创库开放');
  }
  if (!['verified', 'approved'].includes(library.verification_status)) {
    throw fail(409, '音效库还在审核中，暂时不能单文件维护');
  }
  if ((await getSetting(env.DB, 'reviewMode')) === 'all') {
    throw fail(409, '当前审核模式要求整库发版，暂时不能单文件维护');
  }
  return { user: a.user, library } as const;
}

async function readFile(form: FormData, path: string, formats?: readonly string[]): Promise<Uint8Array> {
  const file = form.get('file');
  if (!(file instanceof File) || file.size === 0) throw fail(422, '未收到文件');
  if (file.size > MAX_BYTES) throw fail(413, '单个文件不能超过 32MB');
  const ext = extOf(path);
  if (!AUDIO_RE.test(`x.${ext}`)) throw fail(422, '只支持 wav / ogg / mp3');
  if (formats && !formats.includes(ext)) throw fail(422, `当前只允许上传 ${formats.join(' / ')} 格式`);
  const bytes = new Uint8Array(await file.arrayBuffer());
  const problem = audioFileProblem(ext, bytes);
  if (problem) throw fail(422, problem);
  return bytes;
}

export async function apiOwnerFileReplace(request: Request, env: Env, id: string): Promise<Response> {
  try {
    const own = await ownerLibrary(request, env, id);
    if ('res' in own) return own.res;
    const form = await readForm(request);
    const path = safeRel(form.get('path'));
    if (!path) throw fail(422, '文件路径不合法');
    const original = await queryOne(env.DB, 'SELECT path,format FROM library_files WHERE library_id=? AND path=?', [own.library.id, path]);
    if (!original) throw fail(404, '文件不存在');
    const file = form.get('file');
    if (!(file instanceof File)) throw fail(422, '未收到文件');
    if (extOf(file.name) !== original.format) throw fail(422, `替换文件需与原文件格式一致（.${original.format}）`);
    const bytes = await readFile(form, path);
    await maintainLibraryFile(env, own.library, own.user.id, {
      kind: 'replace', path, bytes, duration: probeAudioDuration(original.format, bytes, bytes.byteLength),
    });
    return json({ ok: true });
  } catch (error) {
    return errorResponse(error, 'owner file replace');
  }
}

export async function apiOwnerFileDelete(request: Request, env: Env, id: string): Promise<Response> {
  try {
    const own = await ownerLibrary(request, env, id);
    if ('res' in own) return own.res;
    const body = await bodyJson(request);
    const path = safeRel(body?.path);
    if (!path) throw fail(422, '文件路径不合法');
    await maintainLibraryFile(env, own.library, own.user.id, { kind: 'delete', path });
    return json({ ok: true });
  } catch (error) {
    return errorResponse(error, 'owner file delete');
  }
}

export async function apiOwnerFileRename(request: Request, env: Env, id: string): Promise<Response> {
  try {
    const own = await ownerLibrary(request, env, id);
    if ('res' in own) return own.res;
    const body = await bodyJson(request);
    const path = safeRel(body?.path);
    const newPath = safeRel(body?.newPath);
    if (!path || !newPath) throw fail(422, '文件路径不合法');
    if (extOf(path) !== extOf(newPath)) throw fail(422, '重命名请保持原扩展名');
    const original = await queryOne(env.DB, 'SELECT path FROM library_files WHERE library_id=? AND path=?', [own.library.id, path]);
    if (!original) throw fail(404, '文件不存在');
    await maintainLibraryFile(env, own.library, own.user.id, { kind: 'rename', path, newPath });
    return json({ ok: true });
  } catch (error) {
    return errorResponse(error, 'owner file rename');
  }
}

export async function apiOwnerFilesOrganize(request: Request, env: Env, id: string): Promise<Response> {
  try {
    const own = await ownerLibrary(request, env, id);
    if ('res' in own) return own.res;
    const bytes = await readBoundedBody(request, 256 * 1024, '请求内容过大');
    let body;
    try {
      body = JSON.parse(new TextDecoder().decode(bytes));
    } catch {
      throw fail(400, '请求内容不合法');
    }
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw fail(422, '整理参数不合法');
    const { moves = [], deletes = [], expectedManifestSha256 } = body;
    if (expectedManifestSha256 !== undefined &&
        (typeof expectedManifestSha256 !== 'string' || !/^[0-9a-f]{64}$/i.test(expectedManifestSha256))) {
      throw fail(422, 'expectedManifestSha256 必须为 64 位十六进制字符串');
    }
    if (!Array.isArray(moves) || !Array.isArray(deletes)) throw fail(422, 'moves 和 deletes 必须为数组');
    if (moves.length + deletes.length > 2000) throw fail(422, '一次最多整理 2000 个文件');

    const sources = new Set<string>();
    const claimSource = (raw: unknown) => {
      const path = safeRel(raw);
      if (!path) throw fail(422, '文件路径不合法');
      if (sources.has(path)) throw fail(422, '同一文件不能重复整理');
      sources.add(path);
      return path;
    };
    const checkedMoves = moves.map(item => {
      const from = claimSource(item?.from);
      const to = safeRel(item?.to);
      if (!to) throw fail(422, '文件路径不合法');
      if (extOf(from) !== extOf(to)) throw fail(422, '重命名请保持原扩展名');
      return { from, to };
    });
    const checkedDeletes = deletes.map(claimSource);
    // 恒等移动仍需核实来源，空操作带摘要时也要检查当前清单。
    if (sources.size || expectedManifestSha256 !== undefined) {
      await maintainLibraryFile(env, own.library, own.user.id, {
        kind: 'organize', moves: checkedMoves, deletes: checkedDeletes,
        expectedManifestSha256: expectedManifestSha256?.toLowerCase(),
      });
    }
    return json({ ok: true, moved: checkedMoves.filter(m => m.from !== m.to).length, deleted: checkedDeletes.length });
  } catch (error) {
    return errorResponse(error, 'owner files organize');
  }
}

export async function apiOwnerFileAdd(request: Request, env: Env, id: string): Promise<Response> {
  try {
    const own = await ownerLibrary(request, env, id);
    if ('res' in own) return own.res;
    const form = await readForm(request);
    const file = form.get('file');
    if (!(file instanceof File)) throw fail(422, '未收到文件');
    const formats = await allowedFormats(env.DB);
    const filename = safeFilename(file.name, formats);
    if (!filename) throw fail(422, `只支持 ${formats.join(' / ')} 文件名`);
    const folder = safeRel(form.get('folder') ?? '') ?? (form.get('folder') ? null : '');
    if (folder === null) throw fail(422, '目录不合法');
    const path = folder ? `${folder}/${filename}` : filename;
    const bytes = await readFile(form, path, formats);
    const format = extOf(path);
    await maintainLibraryFile(env, own.library, own.user.id, {
      kind: 'add', path, filename, category: folder, format, bytes,
      duration: probeAudioDuration(format, bytes, bytes.byteLength),
    });
    return json({ ok: true });
  } catch (error) {
    return errorResponse(error, 'owner file add');
  }
}

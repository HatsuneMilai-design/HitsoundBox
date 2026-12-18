/**
 * uploads.ts — server/upload.mjs 上传管线 + versions.mjs 社区库发布分支的 Worker 移植。
 *
 * 与原实现的关键差异（详见 DESIGN.md §7/§11）：
 *   - 解压暂存从 data/tmp/<uuid>/ 目录改为 R2 三个前缀：
 *       tmp-zip/<uuid>.zip   直接上传的压缩包暂存（扫完即删；key 后缀只是约定）
 *       tmp-mp/<uuid>.zip    分片上传的 complete 目标（扫完即删）
 *       tmp/<uuid>/<path>    解压后的音频文件（建库/发版时搬走）
 *       tmp-meta/<uuid>.json 扫描清单（paths+size+duration，1h 过期由 janitor 清）
 *   - 压缩包读取统一走 archiveReader：zip 走 R2 区间读（不整包进内存），
 *     rar/7z/tar/tar.gz/tar.bz2/tar.xz 整包解压（受上限与 zipGuard 约束）
 *   - 时长解析用自研 audioProbe（wav/mp3/ogg），替代 music-metadata
 *   - 版本快照 = R2 内 get+put 拷贝（无服务端 copy）
 *
 * 路由：
 *   POST /api/uploads/scan                  直接上传（≤16MB，见 DIRECT_UPLOAD_MAX）
 *   POST /api/uploads/multipart/create      分片上传三件套（>16MB 走这里）
 *   POST /api/uploads/multipart/part
 *   POST /api/uploads/multipart/complete    complete 后直接给出扫描结果
 *   POST /api/uploads/multipart/abort
 *   POST /api/libraries                     建库（uploadId → R2 搬运 + D1 行）
 */
import {
  insertLibrary,
  ensureLibraryIds,
  filesOfLibrary,
  getLibrary,
  insertFiles,
  deleteFilesOfLibrary,
  insertVersion,
  setLibraryVersion,
  followerIdsOf,
  libraryFavoriterIds,
  listVersions,
  notifyUsers,
  queryAll,
} from './db';
import {
  json,
  requireAuth,
  requireWriter,
  statusGuard,
  isSuperAdmin,
  canSeeLibrary,
  errorResponse,
  isAdmin,
} from './guards';
import { validateSourceFields, logAdminAction } from './libraries';
import { captureLegacyVersion, stageLibraryRevision, needsContentReview, ensureRevisionSchema, type RevisionFile } from './libraryRevisions';
import { finishLibraryDeletion } from './revisionCleanup';
import { assertWorkshopAppendPaths, nextWorkshopVersion, workshopSourceMatches, type WorkshopSourceFields } from './workshopAppend';
import { uploadMaxBytes, allowedFormats, reviewMode, maxStorageBytesPerUser, maxLibrariesPerUser } from './settings';
import { withUserStorageInvalidation, libraryCountExceeded, storageQuotaExceeded, storageAdmissionSnapshot } from './quota';
import { MULTIPART_PART_BYTES, createMultipartSession, storeMultipartPart, completeMultipartSession, abortMultipartSession } from './multipartUploadSessions';
import { cleanTmp, TMP_TTL_MS } from './tmpCleanup';
export { cleanTmp } from './tmpCleanup';
import { readBoundedBody } from './bodyLimit';
import { guardZipEntries, buildTree, MAX_FILE_SIZE, MAX_TOTAL_UNCOMPRESSED, MAX_ENTRIES, BEATMAP_ARCHIVE_REASON, isBeatmapArchiveName } from './zipGuard';
import { openArchive } from './archiveReader';
import { audioFileProblem, probeAudioDuration } from './audioProbe';
import { sha256 } from './sharedSoundStorage';
import { knownVisibleSoundHashes } from './soundContents';
import { listAllKeys, deleteKeys } from './r2';
import { libraryFileKey, LEGACY_EXTRA_PREFIX, isLibraryInternalPath, type LibraryStorage } from './libraryStorage';
import type { Env } from './env';
import { createScanSession, reserveScanBytes, assertScanLease, finishScan, abortScanLease, readOwnedScan,
  finishScanUse, claimScanForUse, rollbackScanUse, cancelScanSession, type ScanLease } from './scanUploadSessions';

/** ≤16MB 直接 POST /api/uploads/scan；更大的走分片（Workers 免费版请求体上限 100MB） */
export const DIRECT_UPLOAD_MAX = 16 * 1024 * 1024;
/** 分片大小（R2 multipart 要求除最后一片外 ≥5MB） */
export const MULTIPART_PART_SIZE = MULTIPART_PART_BYTES;

const TMP_ZIP = 'tmp-zip/';
const TMP_MP = 'tmp-mp/';
const TMP_DIR = 'tmp/';
const TMP_META = 'tmp-meta/';
const UPLOAD_ID_RE = /^[0-9a-f-]{36}$/i;
const MP_KEY_RE = /^tmp-mp\/[0-9a-f-]{36}\.zip$/i;
const COVER_RE = /^cover\.(jpe?g|png)$/i;
const VERSION_RE = /^\d+\.\d+(\.\d+)?$/;

const fail = (status: number, message: string, extra: any = {}) => {
  const err: any = new Error(message);
  err.status = status;
  Object.assign(err, extra);
  return err;
};

async function bodyJson(request: Request): Promise<any> {
  try {
    // 建库/发版等 JSON 统一限 64KiB；超限按空对象走既有参数校验，避免无界解析。
    return JSON.parse(new TextDecoder().decode(await readBoundedBody(request, 64 * 1024)));
  } catch {
    return {};
  }
}

// ── 扫描管线（两条上传路径共用）──────────────────────────────────────────────

export interface ScanManifest {
  paths: { path: string; size: number; duration: number | null; sha256?: string }[];
  totalFiles: number;
  totalSize: number;
  formats: Record<string, number>;
  createdAt: number;
}

/**
 * 对 R2 里的压缩包对象做 zipGuard 校验 + 解压到 tmp/<uploadId>/ + 写清单。
 * 支持 zip/rar/7z/tar/tar.gz/tar.bz2/tar.xz（archiveReader 统一读取；安全校验
 * 与 zip 时代完全一致，见 zipGuard）。
 * 返回与原版 scan 响应相同的字段。err.status=422 + err.reasons 表示校验失败。
 */
export async function scanZipObject(env: Env, zipKey: string, filename: string, context: {
  lease: ScanLease; user: { id: number; role?: string }; checkLease?: () => Promise<void>;
}): Promise<any> {
  const { lease, user, checkLease } = context;
  const check = async () => { await assertScanLease(env, lease); await checkLease?.(); };
  await check();
  let arc: Awaited<ReturnType<typeof openArchive>> | undefined;
  try {
    if (isBeatmapArchiveName(filename)) throw fail(422, '不支持 .osz', { reasons: [BEATMAP_ARCHIVE_REASON] });
    arc = await openArchive(env.SOUNDS, zipKey, filename);
    const verdict = guardZipEntries(arc.entries, { formats: await allowedFormats(env.DB) });
    if (!verdict.ok) throw fail(422, '压缩包校验未通过', { reasons: verdict.reasons });
    await arc.prepareApproved?.(verdict.files);

    const uploadId = lease.uploadId;
    const paths: string[] = [];
    const sizes = new Map<string, number>();
    const durations = new Map<string, number | null>();
    const hashes = new Map<string, string>();
    const badFiles: string[] = [];
    let written = 0;
    try {
      for (const e of verdict.files) {
        await check();
        const data = await arc.extract(e);
        // 用真实字节数复核（归档元数据可能撒谎）
        if (data.byteLength > MAX_FILE_SIZE) {
          throw fail(422, '文件过大', { reasons: [`单个文件超过 100MB：${e.name}`] });
        }
        written += data.byteLength;
        if (written > MAX_TOTAL_UNCOMPRESSED) {
          throw fail(422, '总大小超限', { reasons: ['解压后总大小超过 1GB'] });
        }
        // 可解码校验：空 WAV 壳 / WAV 装 Ogg 等坏文件不入库，按 skipped 反馈
        const ext = e.name.split('.').pop() ?? '';
        const problem = audioFileProblem(ext, data);
        if (problem) {
          badFiles.push(`${e.name}（${problem}）`);
          continue;
        }
        const hash=await sha256(data);
        await reserveScanBytes(env, lease, data.byteLength, user);
        await check();
        await env.SOUNDS.put(`${TMP_DIR}${uploadId}/${e.name}`, data, { sha256:hash });
        await check();
        paths.push(e.name);
        sizes.set(e.name, data.byteLength);
        durations.set(e.name, probeAudioDuration(ext, data, data.byteLength));
        hashes.set(e.name,hash);
      }
      if (paths.length === 0) {
        throw fail(422, '没有可用的音频文件', { reasons: badFiles });
      }
    } catch (err) {
      // 解压中途失败：清掉已写文件
      await abortScanLease(env, lease);
      throw err;
    }

    const acceptedSize = [...sizes.values()].reduce((a, b) => a + b, 0);
    const known=await knownVisibleSoundHashes(env,[...hashes.values()],user);
    const seen=new Set<string>();
    let reusedFiles=0;
    for (const hash of hashes.values()) { if (known.has(hash) || seen.has(hash)) reusedFiles++; seen.add(hash); }
    const manifest: ScanManifest = {
      paths: paths.map((p) => ({ path: p, size: sizes.get(p)!, duration: durations.get(p) ?? null, sha256:hashes.get(p)! })),
      totalFiles: paths.length,
      totalSize: acceptedSize,
      formats: verdict.formats,
      createdAt: Date.now(),
    };
    try {
      const serialized = JSON.stringify(manifest);
      await reserveScanBytes(env, lease, new TextEncoder().encode(serialized).byteLength, user);
      await check();
      await env.SOUNDS.put(`${TMP_META}${uploadId}.json`, serialized, {
        httpMetadata: { contentType: 'application/json' },
      });
      await check();
      await finishScan(env, lease);
    } catch (err) {
      await abortScanLease(env, lease);
      throw err;
    }
    return {
      uploadId,
      tree: buildTree(paths, sizes),
      totalFiles: paths.length,
      totalSize: acceptedSize,
      formats: verdict.formats,
      skipped: [...verdict.skipped, ...badFiles],
      reusedFiles,
      newFiles:paths.length-reusedFiles,
    };
  } catch (err) {
    await abortScanLease(env, lease);
    throw err;
  } finally {
    await arc?.dispose();
  }
}

export async function readManifest(env: Env, uploadId: any, userId: number): Promise<ScanManifest | null> {
  if (typeof uploadId !== 'string' || !UPLOAD_ID_RE.test(uploadId)) return null;
  if (!(await readOwnedScan(env, userId, uploadId))) return null;
  const obj = await env.SOUNDS.get(`${TMP_META}${uploadId}.json`);
  if (!obj) return null;
  try {
    const m = await obj.json<ScanManifest>();
    if (!Array.isArray(m?.paths)) return null;
    return m;
  } catch {
    return null;
  }
}

/** 删掉一次上传的全部暂存（解压文件 + 清单）。 */
export async function purgeUpload(env: Env, lease: ScanLease) {
  await finishScanUse(env, lease);
}

/** 扫描失败出口：业务校验错误回原文案；未知异常不回原文（2026-10-08 安全自检 M5）。 */
function scanFailure(e: any): Response {
  if (e?.status) return json({ reasons: e.reasons ?? [String(e.message ?? '压缩包解析失败')] }, e.status);
  console.error('[uploads] scan failed', e);
  return json({ reasons: ['压缩包解析失败（文件可能已损坏或格式不受支持）'] }, 422);
}

// ── POST /api/uploads/scan（直接路径）────────────────────────────────────────

export async function apiUploadScan(request: Request, env: Env): Promise<Response> {
  const a = await requireAuth(request, env);
  if ('res' in a) return a.res;
  const deny = statusGuard(a.user);
  if (deny) return deny;

  const overQuota = await storageQuotaExceeded(env, a.user, 0, (msg) => ({ reasons: [msg] }));
  if (overQuota) return overQuota;
  const cap = await uploadMaxBytes(env.DB);
  const limitMB = Math.round(cap / 1024 / 1024);
  const contentLength = Number(request.headers.get('content-length') ?? 0);
  if (contentLength > cap) {
    return json({ reasons: [`压缩包超过 ${limitMB}MB 上限`] }, 413);
  }
  if (contentLength > DIRECT_UPLOAD_MAX + 64 * 1024) {
    return json({ reasons: ['压缩包超过 16MB，请使用分片上传'] }, 413);
  }

  let form: FormData;
  try {
    // Content-Length 可缺失：先按真实字节限制读取，再用同一 Content-Type 解析 multipart。
    const bytes = await readBoundedBody(request, DIRECT_UPLOAD_MAX + 64 * 1024, '上传请求过大');
    const headers = new Headers();
    const contentType = request.headers.get('Content-Type');
    if (contentType) headers.set('Content-Type', contentType);
    form = await new Response(bytes, { headers }).formData();
  } catch (err) {
    if ((err as { status?: unknown })?.status === 413) return json({ reasons: ['压缩包超过 16MB，请使用分片上传'] }, 413);
    return json({ reasons: ['上传失败'] }, 400);
  }
  const file = form.get('file');
  if (!(file instanceof File) || file.size === 0) {
    return json({ reasons: ['未收到文件（字段名 file）'] }, 422);
  }
  // Content-Length 可缺省（分块传输）：按真实大小复核（2026-10-08 安全自检 M3）
  if (file.size > cap) return json({ reasons: [`压缩包超过 ${limitMB}MB 上限`] }, 413);
  if (file.size > DIRECT_UPLOAD_MAX) return json({ reasons: ['压缩包超过 16MB，请使用分片上传'] }, 413);

  // 统一管线：压缩包先落 R2 暂存，之后与分片 complete 走同一条扫描路径
  // （文件名只用于格式识别的扩展名兜底，内容识别以魔数为准）
  const zipKey = `${TMP_ZIP}${crypto.randomUUID()}.zip`;
  let lease: ScanLease | undefined;
  try {
    await cleanTmp(env); // 顺手清过期暂存（对应原版 janitor，保持测试确定性用 await）
    lease = await createScanSession(env, a.user, zipKey, file.size);
    await assertScanLease(env, lease);
    await env.SOUNDS.put(zipKey, await file.arrayBuffer());
    await assertScanLease(env, lease);
    return json(await scanZipObject(env, zipKey, file.name, { lease, user: a.user }));
  } catch (e: any) {
    if (lease) await abortScanLease(env, lease).catch(() => {});
    return scanFailure(e);
  }
}

// ── 分片上传三件套（>16MB 路径）──────────────────────────────────────────────

export async function apiMultipartCreate(request: Request, env: Env): Promise<Response> {
  const a = await requireAuth(request, env);
  if ('res' in a) return a.res;
  const deny = statusGuard(a.user);
  if (deny) return deny;

  const body = await bodyJson(request);
  const size = Number(body?.size);
  // 2026-10-08 安全自检 M3：size 必填（原先缺省即跳过上限检查）；真实大小在 complete 时再核一次
  if (!Number.isFinite(size) || size <= 0) return json({ error: 'size 必填（压缩包字节数）' }, 422);
  const cap = await uploadMaxBytes(env.DB);
  if (size > cap) {
    return json({ error: `压缩包超过 ${Math.round(cap / 1024 / 1024)}MB 上限` }, 413);
  }
  try {
    const admin = isAdmin(env, a.user);
    const snapshot = admin ? { bytes: 0, generation: undefined } : await storageAdmissionSnapshot(env, a.user.id);
    const storageCap = admin ? null : await maxStorageBytesPerUser(env.DB);
    return json(await createMultipartSession(env, a.user.id, size, snapshot.bytes, storageCap, Date.now(), snapshot.generation));
  } catch (err) { return errorResponse(err, 'multipart.create'); }
}

export async function apiMultipartPart(request: Request, env: Env, url: URL): Promise<Response> {
  const a = await requireWriter(request, env);
  if ('res' in a) return a.res;
  const key = url.searchParams.get('key') ?? '';
  const uploadId = url.searchParams.get('uploadId') ?? '';
  const partNumber = Number(url.searchParams.get('partNumber'));
  if (!MP_KEY_RE.test(key)) return json({ error: 'key 非法' }, 422);
  try {
    return json(await storeMultipartPart(env, a.user.id, key, uploadId, partNumber, request));
  } catch (err) { return errorResponse(err, 'multipart.part'); }
}

export async function apiMultipartComplete(request: Request, env: Env): Promise<Response> {
  const a = await requireWriter(request, env);
  if ('res' in a) return a.res;
  const body = await bodyJson(request);
  const key = typeof body?.key === 'string' ? body.key : '';
  const uploadId = typeof body?.uploadId === 'string' ? body.uploadId : '';
  const filename = typeof body?.filename === 'string' ? body.filename : '';
  if (!MP_KEY_RE.test(key)) return json({ error: 'key 非法' }, 422);
  let scan: ScanLease | undefined;
  try {
    const result = await completeMultipartSession(env, a.user.id, key, uploadId, body?.parts, async (checkLease) => {
      // 设置可能在上传途中变化；合并后仍以最新单包上限复核。
      const cap = await uploadMaxBytes(env.DB);
      const head = await env.SOUNDS.head(key);
      if (!head || head.size > cap) throw fail(413, `压缩包超过 ${Math.round(cap / 1024 / 1024)}MB 上限`);
      scan = await createScanSession(env, a.user, key, head.size, { multipartKey: key });
      return scanZipObject(env, key, filename, { lease: scan, user: a.user, checkLease });
    });
    return json(result);
  } catch (err: any) {
    if (scan) {
      await abortScanLease(env, scan).catch(() => {});
      await cancelScanSession(env, a.user.id, scan.uploadId).catch(() => {});
    }
    if (err?.status === 413 || err?.reasons) return scanFailure(err);
    return errorResponse(err, 'multipart.complete');
  }
}

export async function apiMultipartAbort(request: Request, env: Env): Promise<Response> {
  const a = await requireWriter(request, env);
  if ('res' in a) return a.res;
  const body = await bodyJson(request);
  const key = typeof body?.key === 'string' ? body.key : '';
  const uploadId = typeof body?.uploadId === 'string' ? body.uploadId : '';
  if (!MP_KEY_RE.test(key)) return json({ error: 'key 非法' }, 422);
  try {
    await abortMultipartSession(env, a.user.id, key, uploadId);
    return json({ ok: true });
  } catch (err) { return errorResponse(err, 'multipart.abort'); }
}
/** DELETE /api/uploads/:uploadId：账号自己的已完成扫描可主动取消。 */
export async function apiUploadCancel(request: Request, env: Env, uploadId: string): Promise<Response> {
  const a = await requireWriter(request, env);
  if ('res' in a) return a.res;
  if (!UPLOAD_ID_RE.test(uploadId)) return json({ error: '上传标识不合法' }, 422);
  try { await cancelScanSession(env, a.user.id, uploadId); return json({ ok: true }); }
  catch (err) { return errorResponse(err, 'uploads.cancel'); }
}
// ── POST /api/libraries（建库：uploadId → R2 搬运 + D1 行）──────────────────

/** 把扫描暂存搬进库的 live 存储，并同步写 community/<id>/versions/ 快照。 */
async function materializeUpload(
  env: Env,
  uploadId: string,
  manifest: ScanManifest,
  lib: LibraryStorage,
  alsoSnapshot: string | null,
  lease?: ScanLease,
) {
  const rows = [];
  for (const f of manifest.paths) {
    if (lease) await assertScanLease(env,lease);
    const obj = await env.SOUNDS.get(`${TMP_DIR}${uploadId}/${f.path}`);
    if (!obj) throw new Error(`上传内容缺失：${f.path}`);
    if (obj.size !== f.size) throw fail(422,'暂存音频大小已变化，请重新上传');
    await env.SOUNDS.put(libraryFileKey(lib, f.path), obj.body);
    if (alsoSnapshot) {
      const snapshot = await env.SOUNDS.get(`${TMP_DIR}${uploadId}/${f.path}`);
      if (!snapshot || snapshot.size !== f.size) throw fail(422,'暂存音频已变化，请重新上传');
      await env.SOUNDS.put(`community/${lib.id}/versions/${alsoSnapshot}/${f.path}`, snapshot.body);
    }
    rows.push({
      filename: f.path.split('/').pop()!,
      path: f.path,
      category: f.path.includes('/') ? f.path.slice(0, f.path.lastIndexOf('/')) : '',
      format: (f.path.split('.').pop() ?? '').toLowerCase(),
      size: f.size,
      duration: f.duration ?? null,
    });
  }
  rows.sort((x, y) => x.path.localeCompare(y.path));
  return rows;
}

async function creationReceipt(db: D1Database, uploadId: string, ownerId: number, hash: string) {
  await ensureLibraryIds(db);
  return db.prepare(`SELECT r.library_id FROM library_creation_receipts r JOIN libraries l
    ON l.id=r.library_id AND l.owner_id=r.owner_id AND l.initializing=0
    WHERE r.upload_id=? AND r.owner_id=? AND r.request_hash=?`)
    .bind(uploadId,ownerId,hash).first<{library_id:number}>();
}

async function commitCreation(db:D1Database, lease:ScanLease, libraryId:number, visibility:string, hash:string) {
  const { uploadId, userId, token } = lease;
  // A lost D1 acknowledgement must not leave a published library with a reusable scan.
  // The receipt, publication and consumption become visible together, or none do.
  try {
    const [receipt] = await db.batch([
      db.prepare(`INSERT INTO library_creation_receipts(upload_id,owner_id,library_id,request_hash)
        SELECT s.upload_id,s.user_id,l.id,? FROM scan_upload_sessions s JOIN libraries l ON l.owner_id=s.user_id
        WHERE s.upload_id=? AND s.user_id=? AND s.lock_token=? AND s.state='consuming' AND s.lease_until>?
        AND l.id=? AND l.initializing=1`).bind(hash,uploadId,userId,token,Date.now(),libraryId),
      db.prepare(`UPDATE libraries SET initializing=0,visibility=? WHERE id=? AND initializing=1
        AND EXISTS (SELECT 1 FROM library_creation_receipts WHERE upload_id=? AND library_id=?)`)
        .bind(visibility,libraryId,uploadId,libraryId),
      db.prepare(`UPDATE scan_upload_sessions SET state='cleanup' WHERE upload_id=? AND user_id=? AND lock_token=?
        AND state='consuming' AND EXISTS (SELECT 1 FROM library_creation_receipts WHERE upload_id=? AND library_id=?)`)
        .bind(uploadId,userId,token,uploadId,libraryId),
    ]);
    if (!receipt.meta.changes) throw fail(409,'建库上传已过期，请重新上传');
  } catch (error) {
    const published = await creationReceipt(db,uploadId,userId,hash);
    if (published?.library_id !== libraryId) throw error;
  }
}

export async function apiCreateLibrary(request: Request, env: Env): Promise<Response> {
  const a = await requireAuth(request, env);
  if ('res' in a) return a.res;
  const denyStatus = statusGuard(a.user);
  if (denyStatus) return denyStatus;

  const body = await bodyJson(request);
  const { uploadId, name, tags, visibility } = body ?? {};
  const libName = typeof name === 'string' ? name.trim() : '';
  if (libName.length < 1 || libName.length > 60) {
    return json({ error: '音效库名称需为 1–60 个字符' }, 422);
  }
  // Phase G: provenance / source declaration (§45–49)
  const source = validateSourceFields(body);
  if (!source.ok) {
    return json({ error: '来源声明不完整', fields: source.fields }, 422);
  }
  const vis = visibility === 'private' ? 'private' : 'public';
  const tagStr = typeof tags === 'string' ? tags.trim().slice(0, 200) : '';

  if (typeof uploadId !== 'string' || !UPLOAD_ID_RE.test(uploadId)) return json({ error: '上传已过期或不存在，请重新上传' }, 422);
  const requestHash = await sha256(new TextEncoder().encode(JSON.stringify([libName,vis,tagStr,source.fields])));
  const manifest = await readManifest(env, uploadId, a.user.id);
  if (!manifest) {
    const receipt = await creationReceipt(env.DB, uploadId, a.user.id, requestHash);
    if (!receipt) return json({ error: '上传已过期或不存在，请重新上传' }, 422);
    const library = await getLibrary(env.DB,receipt.library_id);
    if (!library || library.owner_id!==a.user.id || library.initializing) return json({ error:'音效库已不可用' },409);
    const rows = (await filesOfLibrary(env.DB,receipt.library_id)) ?? [];
    return json({library:{...library,file_count:rows.length},replayed:true,
      tree:buildTree(rows.map(r=>r.path),new Map(rows.map(r=>[r.path,r.size])))});
  }
  if (manifest.paths.some(f=>isLibraryInternalPath(f.path))) return json({error:'压缩包使用了音效库保留目录，请更换目录名'},422);
  // 每人配额（2026-10-08）：库数 + 存储（新库会写 live + v1.0 快照两份）
  const overCount = await libraryCountExceeded(env, a.user);
  if (overCount) return overCount;
  let lease: ScanLease;
  try { lease = await claimScanForUse(env,a.user,uploadId,manifest.totalSize*2); }
  catch(err) { return errorResponse(err,'uploads.claim'); }
  let committed = false;
  try { return await withUserStorageInvalidation(env, a.user.id, async () => {
    await ensureRevisionSchema(env.DB);
    const f = source.fields;
    // Phase I2: reviewMode='all' 时所有新库进审核队列
    if ((await reviewMode(env.DB)) === 'all') f.verificationStatus = 'pending';
    const libraryId = await insertLibrary(env.DB, {
      owner_id: a.user.id,
      maxLibraries: isAdmin(env, a.user) ? undefined : await maxLibrariesPerUser(env.DB),
      library_name: libName,
      visibility: 'private',
      initializing: 1,
      tags: tagStr,
      source_type: f.sourceType,
      original_creator: f.originalCreator,
      original_creator_id: f.originalCreatorId,
      source_url: f.sourceUrl,
      license_info: f.licenseInfo,
      verification_status: f.verificationStatus,
      version: '1.0',
    });
    try {
      const rows = await materializeUpload(env, uploadId, manifest, { id: libraryId }, '1.0',lease);
      await insertFiles(env.DB, libraryId, rows);
      // v1.0：版本行带完整清单快照
      const initialVersion = await insertVersion(env.DB, {
        library_id: libraryId,
        version: '1.0',
        notes: '初始版本',
        file_changes: rows.map((r) => ({ path: r.path, size: r.size })),
      });
      await env.DB.prepare('UPDATE library_versions SET review_status=? WHERE id=?').bind(f.verificationStatus==='pending'?'pending':'approved',initialVersion).run();
      await assertScanLease(env,lease);
      await commitCreation(env.DB,lease,libraryId,vis,requestHash);
      // 提交点之后库和音频已是正式数据：通知/回读失败只能报错，不能回滚删除。
      committed = true;
      // Phase H1: 公开库通知粉丝；通知失败只记日志，不回滚已提交的库。
      if (vis === 'public' && f.verificationStatus !== 'pending') {
        try {
          await notifyUsers(env.DB, (await followerIdsOf(env.DB, a.user.id)) ?? [], 'library_published', {
            from: { username: a.user.username, osu_id: a.user.osu_id, avatar: a.user.avatar },
            libraryId,
            libraryName: libName,
          });
        } catch (notifyError) {
          console.error('[uploads] library published notification failed', notifyError);
        }
      }
      await finishScanUse(env,lease).catch(err=>console.error('[uploads] completed scan cleanup deferred',err));
      const tree = buildTree(
        rows.map((r) => r.path),
        new Map(rows.map((r) => [r.path, r.size])),
      );
      return json({
        library: { ...(await getLibrary(env.DB, libraryId)), file_count: rows.length },
        tree,
      });
    } catch (err: any) {
      // 仅在提交点之前回滚；已提交库的响应/通知失败保留全部数据。
      if (!committed) {
        const marked = await env.DB.prepare('UPDATE libraries SET initializing=2 WHERE id=? AND initializing=1').bind(libraryId).run();
        if (marked.meta.changes) try {
          await finishLibraryDeletion(env, libraryId);
        } catch(cleanup) { console.error('[uploads] failed library cleanup deferred',cleanup); }
      }
      console.error('[uploads] create library failed', err);
      throw err;
    }
  }); } catch(err) {
    // 已提交后不再把上传租约退回 ready，避免同一 uploadId 被重复建库。
    if (!committed) await rollbackScanUse(env,lease).catch(e=>console.error('[uploads] claim rollback deferred',e));
    return errorResponse(err,'createLibrary');
  }
}

// ── 社区库版本发布（阶段 2 的 501 分支接通）─────────────────────────────────

import { computeListingDiff, type ListingEntry } from './listingDiff';
export { computeListingDiff, type ListingEntry };

/** 新内容只写一次不可变前缀，旧 live 在审核通过前保持可访问。 */
export async function publishCommunityVersion(env: Env, lib: any, user: any, version: any, notes: any, uploadId: any) {
  if(lib.initializing) throw fail(409,'音效库仍在创建，请稍后重试');
  if (lib.owner_id !== user.id && !isSuperAdmin(user)) throw fail(403, '只有库主可以发布新版本');
  const v = typeof version === 'string' ? version.trim() : '';
  if (!VERSION_RE.test(v)) throw fail(422, '版本号格式需为 x.y 或 x.y.z（如 1.1）');
  if (v === lib.version) throw fail(422, `新版本号不能与当前版本相同（当前 v${lib.version}）`);
  const manifest = await readManifest(env, uploadId, user.id);
  if (!manifest) throw fail(422, '上传已过期或不存在，请重新上传');
  if (manifest.paths.some(f => isLibraryInternalPath(f.path) || (lib.sound_storage === 'sounds' && f.path.startsWith(LEGACY_EXTRA_PREFIX)))) {
    throw fail(422, '压缩包使用了音效库保留目录，请更换目录名');
  }
  const indexFiles = lib.sound_storage === 'sounds' ? revisionIndexes(manifest) : [];
  const incoming = manifest.totalSize + indexFiles.reduce((n,f)=>n+f.bytes.byteLength,0);
  const lease = await claimScanForUse(env,user,uploadId,incoming);
  try {
    return await withUserStorageInvalidation(env,lib.owner_id,async()=>{
      await captureLegacyVersion(env,lib);
      const candidate = await stageLibraryRevision(env,lib,user,v,typeof notes==='string'?notes.trim().slice(0,500):'',
        await needsContentReview(env,lib,user),async prefix=>{
          const rows = await materializeUpload(env,uploadId,manifest,{...lib,active_prefix:prefix},null,lease);
          for (const f of indexFiles) { await assertScanLease(env,lease); await env.SOUNDS.put(prefix+f.name,f.bytes,{httpMetadata:{contentType:'application/json'}}); }
          await assertScanLease(env,lease);
          return rows;
        });
      // 候审已落在库前缀，计入正式实占；暂存删除失败仍保留账本，由清理器续扫。
      await finishScanUse(env,lease).catch(err=>console.error('[uploads] completed scan cleanup deferred',err));
      return { library:await getLibrary(env.DB,lib.id), diff:candidate.diff, pending:candidate.pending, revisionId:candidate.revision.id };
    });
  } catch(err) {
    await rollbackScanUse(env,lease).catch(e=>console.error('[uploads] scan rollback deferred',e));
    throw err;
  }
}

/** 复用扫描租约、容量预留和不可变版本CAS；旧内容只在服务端逐文件流式复制。 */
export async function appendWorkshopSound(env: Env, lib: LibraryStorage & { owner_id: number; initializing?: number; version: string; is_system?: number; sound_storage?: string; source_type?: string; verification_status?: string; original_creator?: string; original_creator_id?: number | null; source_url?: string; license_info?: string }, user: { id: number; role?: string }, body: { uploadId: string }) {
  if (lib.owner_id !== user.id || lib.is_system) throw fail(403, '只能保存到自己的用户音效库');
  if (lib.initializing) throw fail(409, '音效库仍在创建，请稍后重试');
  const source = validateSourceFields(body);
  if (!source.ok) throw fail(422, '请完整填写音效来源声明', { fields: source.fields });
  if (!workshopSourceMatches(lib, source.fields as unknown as WorkshopSourceFields)) throw fail(422, '音效来源与此库的声明不同，请新建私人音效库');
  const manifest = await readManifest(env, body.uploadId, user.id);
  if (!manifest) throw fail(422, '上传已过期或不存在，请重新上传');
  if (manifest.paths.some(f => isLibraryInternalPath(f.path) || (lib.sound_storage === 'sounds' && f.path.startsWith(LEGACY_EXTRA_PREFIX)))) throw fail(422, '音效使用了保留目录');
  const existing = await queryAll(env.DB, 'SELECT filename,path,category,format,size,duration FROM library_files WHERE library_id=? ORDER BY path', [lib.id]) as RevisionFile[];
  assertWorkshopAppendPaths(existing, manifest.paths);
  const totalSize = existing.reduce((sum, f) => sum + f.size, 0) + manifest.totalSize;
  if (existing.length + 1 > MAX_ENTRIES || totalSize > MAX_TOTAL_UNCOMPRESSED) throw fail(413, '音效库已达到单库文件数或大小上限，请新建私人音效库');
  // 索引只存在于旧sounds存储的用户库；连同本轮完整不可变副本一起预留。
  const combined = [...existing, ...manifest.paths.map(f => ({ filename: f.path.split('/').pop()!, path: f.path, category: f.path.includes('/') ? f.path.slice(0, f.path.lastIndexOf('/')) : '', format: 'wav', size: f.size, duration: f.duration ?? null }))];
  const indexFiles = lib.sound_storage === 'sounds' ? revisionIndexes({ ...manifest, paths: combined, totalSize }) : [];
  const lease = await claimScanForUse(env, user, body.uploadId, totalSize + indexFiles.reduce((sum, f) => sum + f.bytes.byteLength, 0));
  try {
    return await withUserStorageInvalidation(env, lib.owner_id, async () => {
      await captureLegacyVersion(env, lib);
      const candidate = await stageLibraryRevision(env, lib, user, nextWorkshopVersion(lib.version), `音效工坊：添加 ${manifest.paths[0].path}`.slice(0, 500),
        await needsContentReview(env, lib, user), async prefix => {
          const current = await getLibrary(env.DB, lib.id);
          if (!current || current.version !== lib.version || (current.active_prefix ?? null) !== (lib.active_prefix ?? null)) throw fail(409, '音效库已变化，请刷新后重试');
          for (const file of existing) {
            await assertScanLease(env, lease);
            const obj = await env.SOUNDS.get(libraryFileKey(lib, file.path));
            if (!obj || obj.size !== file.size) throw fail(409, '音效库文件已变化或缺失，请刷新后重试');
            await env.SOUNDS.put(prefix + file.path, obj.body);
          }
          const added = await materializeUpload(env, body.uploadId, manifest, { ...lib, active_prefix: prefix }, null, lease);
          for (const index of indexFiles) {
            await assertScanLease(env, lease);
            await env.SOUNDS.put(prefix + index.name, index.bytes, { httpMetadata: { contentType: 'application/json' } });
          }
          await assertScanLease(env, lease);
          return [...existing, ...added].sort((a, b) => a.path.localeCompare(b.path));
        });
      await finishScanUse(env, lease).catch(error => console.error('[workshop] completed scan cleanup deferred', error));
      return { library: await getLibrary(env.DB, lib.id), diff: candidate.diff, pending: candidate.pending, revisionId: candidate.revision.id };
    });
  } catch (error) {
    await rollbackScanUse(env, lease).catch(cleanup => console.error('[workshop] scan rollback deferred', cleanup));
    throw error;
  }
}

/** 旧首页索引随已批准指针一起切换，候审时不覆盖全局 data/。 */
export function revisionIndexes(manifest: ScanManifest) {
  const sounds = manifest.paths.map(f=>({name:f.path.split('/').pop()!,path:f.path,category:f.path.includes('/')?f.path.slice(0,f.path.lastIndexOf('/')):'',format:f.path.split('.').pop()!.toLowerCase(),size:f.size,duration:f.duration}));
  const encode = new TextEncoder();
  return [
    {name:'_index/audio.json',bytes:encode.encode(JSON.stringify({generatedAt:new Date().toISOString(),soundsDir:'sounds',count:sounds.length,sounds}))},
    {name:'_index/tree.json',bytes:encode.encode(JSON.stringify(buildTree(sounds.map(f=>f.path),new Map(sounds.map(f=>[f.path,f.size])))))},
  ];
}
// ── POST /api/libraries/:id/versions（官方 + 社区两个分支）────────────────────

/**
 * 版本发布（对应 versions.mjs createLibraryVersion，校验顺序一致）：
 *  - 官方库（is_system）：纯元数据版本行（物理内容只读，走 overlay）；
 *  - 社区库：uploadId → publishCommunityVersion（快照 + 搬运 + diff）。
 */
export async function apiCreateVersion(request: Request, env: Env, seg: string): Promise<Response> {
  const a = await requireWriter(request, env);
  if ('res' in a) return a.res;
  const id = Number(seg);
  const lib = Number.isInteger(id) ? await getLibrary(env.DB, id) : null;
  if (!lib) return json({ error: '音效库不存在' }, 404);
  try {
    const body = (await bodyJson(request)) ?? {};
    const { version, notes, uploadId } = body;
    const user = a.user;
    if (lib.owner_id !== user.id && !isSuperAdmin(user)) {
      throw fail(403, '只有库主可以发布新版本');
    }

    let result: { library: any; diff: any; pending?: boolean; revisionId?: string };
    if (body.append === true) {
      result = await appendWorkshopSound(env, lib, user, body);
    } else if (lib.is_system) {
      // 官方库：版本号校验在这里做（社区分支在 publishCommunityVersion 内做）
      const v = typeof version === 'string' ? version.trim() : '';
      if (!VERSION_RE.test(v)) throw fail(422, '版本号格式需为 x.y 或 x.y.z（如 1.1）');
      if (v === lib.version) throw fail(422, `新版本号不能与当前版本相同（当前 v${lib.version}）`);
      // 只记录当前 DB 清单
      const listing = (await queryAll(
        env.DB,
        'SELECT path, size FROM library_files WHERE library_id = ? ORDER BY path',
        [lib.id],
      )) as ListingEntry[];
      await insertVersion(env.DB, {
        library_id: lib.id,
        version: v,
        notes: typeof notes === 'string' ? notes.trim().slice(0, 500) : '',
        file_changes: listing,
      });
      await setLibraryVersion(env.DB, lib.id, v);
      result = {
        library: await getLibrary(env.DB, lib.id),
        diff: { added: [], removed: [], changed: [], total: listing.length },
      };
    } else {
      result = await publishCommunityVersion(env, lib, user, version, notes, uploadId);
    }

    // Phase H1: notify the owner's followers + users who favorited the library
    // （2026-10-08：打回待审 / 不公开的库不发——粉丝也看不到，通知只会泄露库名）
    // 版本已经提交；通知失败只能记录，不能把成功发布回报成 500。
    try {
      const recipients = result.pending || !canSeeLibrary(env, result.library, null) ? [] : [
        ...new Set([
          ...(await followerIdsOf(env.DB, lib.owner_id))!,
          ...(await libraryFavoriterIds(env.DB, lib.id))!,
        ]),
      ].filter((uid) => uid !== user.id);
      await notifyUsers(env.DB, recipients, 'library_version', {
        from: { username: user.username, osu_id: user.osu_id, avatar: user.avatar },
        libraryId: lib.id,
        libraryName: lib.library_name,
        version: result.library.version,
      });
    } catch (error) {
      console.error('[uploads] version notification deferred', error);
    }
    return json({
      library: result.library,
      diff: result.diff,
      pending: result.pending ?? false,
      revisionId: result.revisionId ?? null,
      versions: await listVersions(env.DB, id),
    });
  } catch (err: any) {
    return errorResponse(err, 'createVersion');
  }
}

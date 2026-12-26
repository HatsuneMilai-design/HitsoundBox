/**
 * worker.ts — osu! Sound Library 的 Cloudflare Worker 入口。
 *
 * 阶段 1：只读核心端点 + R2 音频流 + SPA fallback。
 * 阶段 2：auth（osu! OAuth + 会话）、社交与社区写操作（收藏/评分/评论/
 * 关注/通知/文件标签/试听板）、谱面推荐、库管理（PATCH/DELETE/封面/版本恢复）。
 * 阶段 3（当前）：zip 上传管线（直传 ≤80MB + R2 分片三件套）、整库 zip 流式
 * 下载、管理后台全量（admin.mjs + adminOps.mjs）、备份/恢复、reindex。
 *
 * 对应原 Express 栈（server/index.mjs + auth/upload/versions/search/social/stats/
 * recommendations/admin/adminOps），响应形状逐字对齐；差异仅在基础设施：
 *   - node:sqlite → D1（db.ts 异步移植）
 *   - 本地磁盘音频 → R2 桶（key 约定见 DESIGN.md）
 *   - dist/ 静态托管 + SPA fallback → Workers 静态资产绑定（ASSETS）
 *
 * 社区页面专属热榜与精选接口已退役，未知 API 返回 404；普通音效库流及权限保留。
 * 旧版 app.db 备份包在线恢复按设计 422 拒收，引导走 cloud/scripts/migrate-db.mjs 离线导入。
 */
import {
  getUserById,
  getLibrary,
  getSystemLibrary,
  getLegacySoundLibrary,
  listLibraries,
  libSelect,
  filesOfLibrary,
  fileTagsMap,
  librarySocialStats,
  listVersions,
  listComments,
  incrFileStat,
  queryAll,
  queryOne,
  followerCount,
  followingCount,
  isFollowing,
  listRecommendations,
  countRecommendations,
  countLibraries,
} from './db';
import { ensureFileCounts } from './fileCounts';
import { ensureLibraryClassification } from './libraryClassification';
import { LEGACY_EXTRA_PREFIX, libraryFileKey, libraryLivePrefix } from './libraryStorage';
import { OFFICIAL_STABLE_SOUNDS, STABLE_BASE_URL, STABLE_INDEX_PREFIX } from '../../src/lib/officialStable';
import { searchAll } from './search';
import { apiUserBeatmaps, apiUserBeatmapCounts } from './profileBeatmaps';
import { backfillBeatmapMetadata } from './beatmapMetadata';
import { apiOfficialBeatmapSearch } from './officialBeatmapSearch';
import { apiMascotChat } from './mascot';
import { hit, rateLimitsEnabled } from './rateLimit';
import { getPublicSettings } from './settings';
import type { Env } from './env';
import { createSharedSoundBucket } from './sharedSoundStorage';
import { recordStoredSound, recordSoundLocation, invalidateMutableSoundMetadata, withSoundMetadata, withSearchSoundMetadata } from './soundContents';
import { runSoundContentBackfill } from './soundContentBackfill';
import { apiSoundMaintenance } from './soundMaintenanceApi';
import { json, privateJson, sessionSubjectForStatus, sessionUser, statusGuard, isAdmin, canViewUnreviewed, canSeeLibrary, internalError, errorResponse } from './guards';
import { isPublicLibrary } from './publicLibraryPolicy';
import {
  apiAuthOsu,
  apiAuthOsuCallback,
  apiAuthMock,
  apiMe,
  apiPatchMe,
  apiAuthLogout,
} from './auth';
import { apiDesktopStart, apiDesktopRequest, apiDesktopConfirm, apiDesktopExchange, cleanupDesktopAuth } from './desktopAuth';
import {
  apiDesktopDownloadLatest,
  apiDesktopDownloadVersion,
  apiDesktopLatest,
  apiDesktopFrontendOtaDownload,
  apiDesktopFrontendOtaLatest,
  apiAdminDesktopLatest,
  apiDesktopUpdaterLatest,
} from './desktopReleases';
import {
  apiFavoriteToggle,
  apiFavoritesMine,
  apiRating,
  apiCommentPost,
  apiCommentDelete,
  apiFollowToggle,
  apiFollowsMine,
  apiNotifications,
  apiNotificationsRead,
  apiBoardsMine,
  apiBoardCreate,
  apiBoardDelete,
  apiFileTagAdd,
  apiFileTagDelete,
} from './social';
import {
  apiAdminChangelogCreate,
  apiAdminChangelogDelete,
  apiAdminChangelogList,
  apiAdminChangelogRestore,
  apiAdminChangelogUpdate,
  apiChangelog,
  syncChangelogNotifications,
} from './changelogNotifications';
import {
  apiPatchLibrary,
  apiDeleteLibrary,
  apiCoverPost,
  apiCoverGet,
  apiRestoreVersion,
} from './libraries';
import {
  apiUploadScan,
  apiMultipartCreate,
  apiMultipartPart,
  apiMultipartComplete,
  apiMultipartAbort,
  apiCreateLibrary,
  apiCreateVersion,
  apiUploadCancel,
} from './uploads';
import { readBoundedBody } from './bodyLimit';
import { ensureRevisionSchema, getLibraryRevision, revisionFiles, pendingRevision } from './libraryRevisions';
import { apiRevisionCancel } from './revisionCancellation';
import { cleanupExpiredScanSessions, cleanupExpiredPersistentWrites } from './scanUploadSessions';
import { cleanupExpiredEditorBlobs, sweepEditorOrphans } from './editorBlobReservations';
import {
  apiNewcomerEventGet, apiNewcomerEventConfigPut, apiNewcomerEventReviewerAdd, apiNewcomerEventReviewerPatch, apiNewcomerEventReviewerDelete,
  apiNewcomerEventSubmit, apiNewcomerEventSubmissionPatch, apiNewcomerEventSubmissionDelete,
  apiNewcomerEventSubmissionOszGet, cleanupExpiredNewcomerEventOsz,
} from './newcomerEvent';
import { cleanupExpiredMultipartSessions } from './multipartUploadSessions';
import { cleanTmp } from './tmpCleanup';
import { cleanupFailedLibraryWrites } from './revisionCleanup';
import { apiLibraryDownloadZip } from './zipDownload';
export { LibraryZipPartDO } from './libraryZipParts';
import { cleanupDeletingEventPosts, cleanupOrphanEventMedia, eventPostsRoute } from './eventPosts';
import { SECURITY_HEADERS } from './securityHeaders';
import { edgeCacheable, edgeMatch, edgePut, purgeEdge } from './edgeCache';
import { SQL_FILE_EXISTS } from './hotQueries';
import {
  apiEditorBlobGet,
  apiEditorBlobPut,
  apiEditorBlobsCheck,
  apiEditorSaveCreate,
  apiEditorSaveDelete,
  apiEditorFileDelete,
  apiEditorSaveGet,
  apiEditorSaveMeta,
  apiEditorSavesList,
  ensureEditorSchema,
} from './editorSaves';
import { apiEditorRecipients, apiEditorTransferCreate, apiEditorTransfersList, apiEditorTransferAccept,
  apiEditorTransferBlobGet, apiEditorTransferRespond, cleanupExpiredEditorTransfers } from './editorTransfers';
import { apiWorkshopBlobPut, apiWorkshopBlobGet, apiWorkshopProjectsList, apiWorkshopProjectCreate, apiWorkshopProjectGet, apiWorkshopProjectDelete } from './workshopProjects';
import { apiEditorSkinsList, apiEditorSkinGet, apiEditorSkinCreate, apiEditorSkinDelete, apiSkinBlobsCheck, apiSkinBlobGet, apiSkinBlobPut } from './editorSkins';
import {
  apiLiveRoomCreate,
  apiLiveRoomTicket,
  apiLiveRoomStatus,
  apiLiveRoomWs,
  apiLiveRoomClose,
  apiLiveBlobsCheck,
  apiLiveBlobsBatchPut,
  apiLiveBlobPut,
  apiLiveBlobGet,
  cleanupExpiredLiveRooms,
} from './liveApi';
export { LiveRoomDO } from './liveRoom';
import {
  apiSiteEventsTicket,
  apiSiteEventsWs,
  dispatchMutationSiteEvents,
} from './siteEvents';
export { SiteEventsDO } from './siteEvents';
import {
  apiNotificationPrefsGet,
  apiNotificationPrefsPut,
} from './notificationPrefs';
import {
  apiAdminLogs,
  apiAdminDashboard,
  apiAdminUsers,
  apiAdminUserRole,
  apiAdminUserStatus,
} from './admin';
import {
  apiOwnerFileAdd,
  apiOwnerFileDelete,
  apiOwnerFileRename,
  apiOwnerFileReplace,
  apiOwnerFilesOrganize,
} from './ownerFiles';
import {
  apiAdminSettingsGet,
  apiAdminSettingsPut,
  apiAdminLibraries,
  apiAdminLibraryStatus,
  apiAdminFiles,
  apiAdminFileDelete,
  apiAdminFileReplace,
  apiAdminFileRegen,
  apiAdminReviewList,
  apiAdminReviewAction,
  apiReportCreate,
  apiAdminReports,
  apiAdminReportAction,
  apiAdminComments,
  apiAdminCommentStatus,
  apiAdminCommentDelete,
  apiAdminOfficialUpload,
  apiAdminOfficialDelete,
  apiAdminStorage,
  apiAdminCleanTmp,
  apiAdminReindex,
  apiAdminBackup,
  apiAdminBackupRestore,
} from './adminOps';
import { apiOperations, readiness, recordMaintenance } from './operations';
import {
  apiRecommendationsList,
  apiRecommendationCreate,
  apiRecommendationDelete,
  apiBeatmapsetDifficulties,
  apiRecommendationPatch,
} from './recs';
import {
  apiModQueuesList,
  apiModQueueMeGet,
  apiModQueueMePut,
  apiModQueueByUser,
  apiModQueueSubmit,
  apiModQueueSubmissionPatch,
  apiModQueueSubmissionDelete,
  apiModQueueSubmissionCoverGet,
  apiModQueueSubmissionOszGet,
  cleanupExpiredModQueueOsz,
} from './modQueues';
import { ensureRecommendationComment } from './db';

export type { Env };

// ── R2 静态音频流（对应 express.static(SOUNDS_DIR, { maxAge: '1h' }) + Range）──

const AUDIO_TYPES: Record<string, string> = {
  wav: 'audio/wav',
  mp3: 'audio/mpeg',
  ogg: 'audio/ogg',
};

function contentTypeFor(key: string): string {
  const ext = key.split('.').pop()?.toLowerCase() ?? '';
  return Object.hasOwn(AUDIO_TYPES, ext) ? AUDIO_TYPES[ext] : 'application/octet-stream';
}

/**
 * 把 URL 路径余段安全地映射为 R2 key 相对路径（对应 resolveInside 的遍历防护）。
 * 逐段 decodeURIComponent；拒绝 NUL、`..`、`.`、反斜杠与盘符；失败返回 null。
 */
function safeRelPath(rawPath: string): string | null {
  if (!rawPath || rawPath.includes('\0')) return null;
  const segs: string[] = [];
  for (const raw of rawPath.split('/')) {
    if (raw === '') continue; // 折叠多余斜杠
    let seg: string;
    try {
      seg = decodeURIComponent(raw);
    } catch {
      return null;
    }
    if (seg.includes('\0') || seg === '..' || seg === '.' || seg.includes('\\')) return null;
    if (seg.includes('/')) return null; // 解码后又出现的分隔符（如 %2E%2E%2F）
    if (/^[a-zA-Z]:/.test(seg)) return null; // Windows 盘符
    segs.push(seg);
  }
  return segs.length ? segs.join('/') : null;
}

/** query 参数版防护（/api/download?path= 用）：路径已是解码文本。 */
function safeRelPathFromQuery(rel: string): string | null {
  if (!rel || rel.includes('\0') || rel.includes('\\') || rel.startsWith('/')) return null;
  if (/^[a-zA-Z]:/.test(rel)) return null;
  const segs = rel.split('/').filter((s) => s !== '');
  if (segs.some((s) => s === '..' || s === '.')) return null;
  return segs.length ? segs.join('/') : null;
}

interface ServeOpts {
  /** 404 时的错误文案（对齐 Express 各挂载点：'sound not found' / 'file not found'） */
  notFound: string;
  /** 设置 Content-Disposition: attachment（对应 res.download） */
  downloadName?: string;
  /** 可撤回的库资源必须回源复核权限，包括尚处于公开状态的资源。 */
  privateCache?: boolean;
}

/** 从 R2 流式返回一个对象，支持 Range（bytes=a-b / a- / -b）和条件读取。 */
async function serveR2(env: Env, key: string, request: Request, opts: ServeOpts): Promise<Response> {
  const rangeHeader = request.headers.get('Range');

  // HEAD：只回元信息
  if (request.method === 'HEAD') {
    const head = await env.SOUNDS.head(key);
    if (!head) return json({ error: opts.notFound }, 404);
    return new Response(null, {
      status: 200,
      headers: baseHeaders(head, contentTypeFor(key), opts),
    });
  }

  if (rangeHeader) {
    // 需要先知道总大小才能解析后缀范围与构造 Content-Range
    const head = await env.SOUNDS.head(key);
    if (!head) return json({ error: opts.notFound }, 404);
    const total = head.size;
    const m = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader.trim());
    let start: number | null = null;
    let end: number | null = null;
    if (m) {
      if (m[1] === '' && m[2] !== '') {
        // 后缀范围：最后 N 字节
        const n = Number(m[2]);
        if (n > 0) {
          start = Math.max(0, total - n);
          end = total - 1;
        }
      } else if (m[1] !== '') {
        start = Number(m[1]);
        end = m[2] === '' ? total - 1 : Math.min(Number(m[2]), total - 1);
      }
    }
    if (start == null || end == null || start > end || start >= total) {
      return new Response(null, {
        status: 416,
        headers: { 'Content-Range': `bytes */${total}` },
      });
    }
    const obj = await env.SOUNDS.get(key, {
      range: { offset: start, length: end - start + 1 },
    });
    if (!obj) return json({ error: opts.notFound }, 404);
    const headers = baseHeaders(obj, contentTypeFor(key), opts);
    headers.set('Content-Range', `bytes ${start}-${end}/${total}`);
    headers.set('Content-Length', String(end - start + 1));
    return new Response(obj.body, { status: 206, headers });
  }

  // 条件请求（2026-10-09 省额度）：浏览器缓存过期后带 If-None-Match / If-Modified-Since 回来问「变了吗」，
  // 交给 R2 判断，没变就回 304（不读正文、不传字节）。
  const obj = await env.SOUNDS.get(key, conditionalRead(request));
  if (!obj) return json({ error: opts.notFound }, 404);
  const headers = baseHeaders(obj, contentTypeFor(key), opts);
  if (!('body' in obj)) {
    headers.delete('Content-Length');
    return new Response(null, { status: 304, headers });
  }
  return new Response(obj.body, { status: 200, headers });
}

function conditionalRead(request:Request): R2GetOptions | undefined {
  return ['If-Match','If-None-Match','If-Modified-Since','If-Unmodified-Since'].some(name => request.headers.has(name))
    ? { onlyIf:request.headers } : undefined;
}

function baseHeaders(
  meta: { size: number; httpEtag: string; uploaded: Date },
  contentType: string,
  opts: ServeOpts,
): Headers {
  const h = new Headers({
    'Content-Type': contentType,
    'Content-Length': String(meta.size),
    // 可撤回的资源须先验证访问权限，再使用条件请求返回 304。
    'Cache-Control': opts.privateCache
      ? 'private, no-cache, must-revalidate'
      : 'public, max-age=86400, stale-while-revalidate=604800',
    'Accept-Ranges': 'bytes',
    ETag: meta.httpEtag,
    'Last-Modified': meta.uploaded.toUTCString(),
  });
  if (opts.downloadName) {
    const rawName = opts.downloadName.replace(/[\r\n]/g, '');
    const asciiFallback = rawName.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '') || 'download';
    h.set(
      'Content-Disposition',
      `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encodeURIComponent(rawName)}`,
    );
  }
  return h;
}

/**
 * 下载是否计数（2026-10-08 安全自检 M2）：无 Range 或从第 0 字节开始的请求才算一次下载，
 * 断点续传 / 播放器分段读取不重复计（原先每个 Range 请求都 +1）。
 */
function countsAsDownload(request: Request): boolean {
  if (request.method !== 'GET') return false;
  const range = request.headers.get('Range');
  return !range || /^bytes=0-/.test(range.trim());
}

/** 只统计实际成功返回正文的下载；HEAD、304、无效 Range 不增加下载数。 */
async function countedFileDownload(request: Request, env: Env, id: number, rel: string, response: Response) {
  if ((response.status === 200 || response.status === 206) && countsAsDownload(request)) {
    try {
      await incrFileStat(env.DB, id, rel, 'downloads');
    } catch (err) {
      await response.body?.cancel().catch(() => {});
      throw err;
    }
  }
  return response;
}

// ── data/*.json（R2 中的 data/audio.json、data/tree.json）────────────────────

async function dataEndpoint(request: Request, env: Env, filename: string, hint: string): Promise<Response> {
  const lib = await getLegacySoundLibrary(env.DB);
  const viewer=await sessionUser(request, env);
  if (!canSeeLibrary(env, lib, viewer)) return json({ error: '音效库不存在' }, 404);
  const indexKey = lib?.active_prefix ? `${libraryLivePrefix(lib)}_index/${filename}` : `data/${filename}`;
  const obj = await env.SOUNDS.get(indexKey, filename==='audio.json' ? undefined : conditionalRead(request));
  if (!obj) {
    return json({ error: `${filename} not found`, hint: `未找到音效索引，请运行 ${hint}` }, 404);
  }
  // 每次读取先验证旧库的可见性。树索引支持 ETag，音效索引重新补充来源并禁用持久缓存。
  const headers = { 'Cache-Control': 'private, no-cache, must-revalidate', ETag: obj.httpEtag };
  if (!('body' in obj)) return new Response(null, { status: 304, headers });
  let data: any;
  try {
    data = await obj.json();
  } catch {
    return json({ error: `failed to parse ${filename}` }, 500);
  }
  if (filename==='audio.json' && lib && Array.isArray(data.sounds)) {
    // Source names in this shared directory must be visible to every authorized reader.
    data.sounds=await withSoundMetadata(env,lib,data.sounds,null);
    return json(data,200,{'Cache-Control':'private, no-store'});
  }
  return json(data, 200, headers);
}

// ── 阶段 1 只读 API 处理器 ───────────────────────────────────────────────────

/** GET /api/libraries — upload.mjs:495 */
async function apiLibraries(request: Request, env: Env, url: URL) {
  const query = url.searchParams.get('query') ?? '';
  const viewer = await sessionUser(request, env);
  return json({
    libraries: await listLibraries(env.DB, {
      query,
      publicOnly: true,
      viewerId: (viewer as any)?.id ?? null,
    }),
  });
}

/** GET /api/libraries/mine — upload.mjs:503（只读但需登录） */
async function apiLibrariesMine(request: Request, env: Env) {
  const user = await sessionUser(request, env);
  if (!user) return privateJson({ error: '请先登录' }, 401);
  const filters = { ownerId: (user as any).id, publicOnly: false };
  return privateJson({
    libraries: await listLibraries(env.DB, filters),
    totalCount: await countLibraries(env.DB, filters),
  });
}

/** GET /api/libraries/:id — upload.mjs:507（含 private/hidden/未过审三重门禁） */
async function apiLibraryDetail(request: Request, env: Env, seg: string) {
  const id = Number(seg);
  if (!Number.isInteger(id)) return json({ error: '音效库不存在' }, 404);
  const lib = await getLibrary(env.DB, id);
  if (!lib) return json({ error: '音效库不存在' }, 404);
  const viewer = await sessionUser(request, env);
  if ((lib as any).visibility !== 'public' && (viewer as any)?.id !== (lib as any).owner_id) {
    return json({ error: '音效库不存在' }, 404); // private: hidden
  }
  // Phase I2: admin-hidden libraries are owner/admin-only
  if ((lib as any).status === 'hidden' && (viewer as any)?.id !== (lib as any).owner_id && !isAdmin(env, viewer)) {
    return json({ error: '音效库不存在' }, 404);
  }
  // Phase G: pending / rejected reuploads are owner/admin-only (§45–49)
  if (
    !(lib as any).is_system &&
    !['verified', 'approved'].includes((lib as any).verification_status) &&
    !canViewUnreviewed(env, lib, viewer)
  ) {
    return json({ error: '音效库不存在' }, 404);
  }
  const owner = await getUserById(env.DB, (lib as any).owner_id);
  // Phase H1: serialize social stats onto the library and tags onto files
  const tagsMap = await fileTagsMap(env.DB, id);
  const files = (await filesOfLibrary(env.DB, id))!.map((frow: any) => ({
    ...frow,
    tags: tagsMap?.[frow.path] ?? [],
  }));
  const respond = isPublicLibrary(lib) ? json : privateJson;
  return respond({
    library: { ...lib, ...(await librarySocialStats(env.DB, id)) },
    owner: owner
      ? { username: (owner as any).username, avatar: (owner as any).avatar, osu_id: (owner as any).osu_id }
      : null,
    files: await withSoundMetadata(env,lib,files,viewer),
  });
}

/** GET /api/libraries/:id/comments — social.mjs:167（canSeeLibrary 门禁） */
async function apiLibraryComments(request: Request, env: Env, seg: string) {
  const id = Number(seg);
  const lib = Number.isInteger(id) ? await getLibrary(env.DB, id) : null;
  const viewer = await sessionUser(request, env);
  if (!canSeeLibrary(env, lib, viewer)) return json({ error: '音效库不存在' }, 404);
  const rows = (await listComments(env.DB, (lib as any).id))!.map((c: any) => ({
    id: c.id,
    library_id: c.library_id,
    parent_id: c.parent_id,
    content: c.content,
    created_at: c.created_at,
    user: { username: c.username, avatar: c.avatar, osu_id: c.osu_id },
  }));
  const respond = isPublicLibrary(lib) ? json : privateJson;
  return respond({ comments: rows });
}

/** GET /api/libraries/:id/versions — versions.mjs:193（2026-10-08 安全自检：私有 / 下架 / 待审统一 canSeeLibrary） */
async function apiLibraryVersions(request: Request, env: Env, seg: string) {
  const id = Number(seg);
  const lib = Number.isInteger(id) ? await getLibrary(env.DB, id) : null;
  const viewer=await sessionUser(request,env);
  if (!canSeeLibrary(env, lib, viewer)) {
    return json({ error: '音效库不存在' }, 404);
  }
  const own=canViewUnreviewed(env,lib,viewer);
  const versions=(await listVersions(env.DB,id)??[]).filter((v:any)=>own || v.review_status==='approved');
  if(own) {
    const revisions=await queryAll(env.DB,"SELECT * FROM library_revisions WHERE library_id=? AND state IN ('pending','rejected') ORDER BY created_at DESC LIMIT 100",[id]);
    versions.unshift(...revisions.map((r:any)=>({id:r.id,library_id:id,version:r.version,notes:r.notes,created_at:r.created_at,file_count:r.file_count,review_status:r.state,revision_id:r.id,file_changes:JSON.parse(r.diff)})));
  }
  const respond = isPublicLibrary(lib) && !own ? json : privateJson;
  return respond({ versions, current: (lib as any)!.version });
}

/** 候审预览有独立权限，不能因为旧正式库公开就让候审文件公开。 */
async function apiRevisionRead(request: Request,env: Env,url: URL,seg: string,token: string,file: boolean) {
  const id=Number(seg),lib=Number.isInteger(id)?await getLibrary(env.DB,id):null;
  const viewer=await sessionUser(request,env);
  if(!lib || !canViewUnreviewed(env,lib,viewer)) return json({error:'版本提交不存在'},404);
  const initial=token==='initial';
  if(initial && lib.verification_status!=='pending') return json({error:'版本提交不存在'},404);
  const revision=initial?{id:'initial',version:lib.version,state:'pending',created_at:lib.created_at,prefix:libraryLivePrefix(lib)}:await getLibraryRevision(env.DB,id,token);
  if(!revision || revision.state==='staging') return json({error:'版本提交不存在'},404);
  if(!file) {
    const files=initial?await queryAll(env.DB,'SELECT filename,path,category,format,size,duration FROM library_files WHERE library_id=? ORDER BY path',[id]):await revisionFiles(env.DB,token);
    const storage={...lib,active_prefix:initial?lib.active_prefix:revision.prefix};
    const rows=await withSoundMetadata(env,storage,files.map((f:any,n:number)=>({...f,id:n+1,library_id:id})),viewer);
    return json({revision,files:rows},200,{'Cache-Control':'private, no-store'});
  }
  const rel=safeRelPathFromQuery(url.searchParams.get('path')??'');
  if(!rel || !await queryOne(env.DB, initial ? SQL_FILE_EXISTS : 'SELECT 1 FROM library_revision_files WHERE revision_id=? AND path=? LIMIT 1', [initial ? id : token, rel])) {
    return json({error:'文件不存在'},404);
  }
  const prefix=revision.prefix;
  if(prefix!==libraryLivePrefix(lib) && prefix!==`community/${id}/` && !(lib.sound_storage==='sounds' && prefix==='sounds/') && !new RegExp(`^community/${id}/revisions/[0-9a-f-]{36}/$`,'i').test(prefix)) return json({error:'文件不存在'},404);
  const key=initial?libraryFileKey(lib,rel):prefix==='sounds/'?libraryFileKey({...lib,active_prefix:null},rel):prefix+rel;
  const res=await serveR2(env,key,request,{notFound:'文件不存在',privateCache:true,downloadName:url.searchParams.get('download')==='1'?rel.split('/').pop():undefined});
  const headers=new Headers(res.headers); headers.set('Cache-Control','private, no-store');
  return new Response(res.body,{status:res.status,headers});
}

/** GET /api/search — search.mjs:202（Phase H1 过滤参数全保留） */
async function apiSearch(request: Request, env: Env, url: URL) {
  if (request.method === 'HEAD') {
    return new Response(null, { headers: { 'Content-Type': 'application/json; charset=utf-8' } });
  }
  const viewer = await sessionUser(request, env);
  const sp = url.searchParams;
  if ((sp.get('q') ?? '').trim()) {
    const who = viewer ? `u:${(viewer as any).id}` : `ip:${request.headers.get('CF-Connecting-IP') ?? 'unknown'}`;
    if (!(await hit(env, 'search', who))) {
      return json({ error: '搜索请求过于频繁，请稍后重试' }, 429, { 'Retry-After': '60' });
    }
  }
  const filters = {
    format: sp.get('format') ?? undefined,
    minSize: sp.get('minSize') ?? undefined,
    maxSize: sp.get('maxSize') ?? undefined,
    minDur: sp.get('minDur') ?? undefined,
    maxDur: sp.get('maxDur') ?? undefined,
    offset: sp.get('offset') ?? undefined,
    beatmapOffset: sp.get('beatmapOffset') ?? undefined,
    sort: sp.get('sort') ?? undefined,
    minRating: sp.get('minRating') ?? undefined,
    minDownloads: sp.get('minDownloads') ?? undefined,
    tag: sp.get('tag') ?? undefined,
    libSort: sp.get('libSort') ?? undefined,
  };
  const requestedScope = sp.get('scope');
  const scope = requestedScope === 'files' || requestedScope === 'beatmaps' ? requestedScope : 'all';
  const result=await searchAll(env.DB, sp.get('q'), (viewer as any)?.id ?? null, filters, scope);
  result.files=await withSearchSoundMetadata(env,result.files,viewer);
  return json(result);
}

/** GET /api/users/:osuId — search.mjs:222（公开用户主页） */
async function apiUserProfile(request: Request, env: Env, seg: string) {
  const osuId = Number(seg);
  if (!Number.isInteger(osuId)) return json({ error: '用户不存在' }, 404);
  const user = await queryOne(env.DB, 'SELECT * FROM users WHERE osu_id = ?', [osuId]);
  if (!user) return json({ error: '用户不存在' }, 404);
  const viewer = await sessionUser(request, env);
  const self = (viewer as any)?.id === (user as any).id;
  const sp = new URL(request.url).searchParams;
  const rawLimit = sp.get('libraries_limit');
  const parsedLimit = rawLimit !== null ? Number(rawLimit) : 200;
  const librariesLimit = Number.isFinite(parsedLimit)
    ? Math.min(200, Math.max(1, Math.trunc(parsedLimit)))
    : 200;
  const rawOffset = sp.get('libraries_offset');
  const parsedOffset = rawOffset !== null ? Number(rawOffset) : 0;
  const librariesOffset = Number.isFinite(parsedOffset)
    ? Math.max(0, Math.trunc(parsedOffset))
    : 0;
  const libraries = await queryAll(
    env.DB,
    `${libSelect()}
     WHERE l.owner_id = ? ${self ? '' : `AND l.visibility = 'public' AND (l.is_system = 1 OR l.verification_status IN ('verified','approved')) AND (l.status IS NULL OR l.status != 'hidden')`}
     ORDER BY l.is_system DESC, l.created_at DESC, l.id DESC LIMIT ? OFFSET ?`,
    [(user as any).id, librariesLimit, librariesOffset],
  );
  const librariesTotal = await countLibraries(env.DB, { ownerId: user.id, publicOnly: !self });
  const respond = viewer ? privateJson : json;
  return respond({
    user: {
      id: (user as any).id,
      osu_id: (user as any).osu_id,
      username: (user as any).username,
      avatar: (user as any).avatar,
      profile_url: (user as any).profile_url,
      country: (user as any).country,
      pp: (user as any).pp,
      accuracy: (user as any).accuracy,
      rank: (user as any).rank,
      bio: (user as any).bio,
      is_system_user: Boolean((user as any).is_system_user),
      created_at: (user as any).created_at,
      // Phase H1: social counts + requester's follow state
      follower_count: await followerCount(env.DB, (user as any).id),
      following_count: await followingCount(env.DB, (user as any).id),
      is_following: viewer ? await isFollowing(env.DB, (viewer as any).id, (user as any).id) : false,
    },
    libraries,
    libraries_total: librariesTotal,
    libraries_offset: librariesOffset,
    libraries_limit: librariesLimit,
    libraries_has_more: librariesOffset + libraries.length < librariesTotal,
    recommendations_total: await countRecommendations(env.DB, user.id),
    recommendations: await listRecommendations(env.DB, { userId: (user as any).id }),
  });
}

/** GET /api/download?path= — index.mjs:85（官方库文件下载，计数） */
async function apiDownload(request: Request, env: Env, url: URL) {
  const rel = safeRelPathFromQuery(url.searchParams.get('path') ?? '');
  if (!rel) return json({ error: 'file not found' }, 404);
  const stable = rel.startsWith(STABLE_INDEX_PREFIX);
  const lib = stable ? await getSystemLibrary(env.DB) : await getLegacySoundLibrary(env.DB);
  if (!canSeeLibrary(env, lib, await sessionUser(request, env))) return json({ error: 'file not found' }, 404);
  if (!(await queryOne(env.DB, SQL_FILE_EXISTS, [(lib as any).id, rel]))) return json({ error: 'file not found' }, 404);
  if (stable) {
    return countedFileDownload(request, env, (lib as any).id, rel, await serveStable(request, env, rel, true));
  }
  const key = libraryFileKey(lib as any, rel);
  // 旧下载地址计入实际 Lasse 库，稳定官方资源计入独立系统库。
  // serveR2 的 HEAD／GET 已取得元信息，下载端点不再额外先 head 一次。
  return countedFileDownload(request, env, (lib as any).id, rel, await serveR2(env, key, request, {
    notFound: 'file not found',
    downloadName: rel.split('/').pop(),
    privateCache: true,
  }));
}

/** GET /api/libraries/:id/file/download — stats.mjs:54（社区库文件下载，计数） */
async function apiLibraryFileDownload(request: Request, env: Env, url: URL, seg: string) {
  const id = Number(seg);
  const lib = Number.isInteger(id) ? await getLibrary(env.DB, id) : null;
  if (!lib || (lib as any).is_system) return json({ error: '音效库不存在' }, 404);
  // 2026-10-08 安全自检 H1：私有 / 下架 / 待审库只给库主或管理员（原先任何人可下）
  if (!canSeeLibrary(env, lib, await sessionUser(request, env))) {
    return json({ error: '音效库不存在' }, 404);
  }
  const rel = safeRelPathFromQuery(url.searchParams.get('path') ?? '');
  if (!rel) return json({ error: 'file not found' }, 404);
  if (!(await queryOne(env.DB, SQL_FILE_EXISTS, [id, rel]))) return json({ error: 'file not found' }, 404);
  const key = libraryFileKey(lib as any, rel);
  return countedFileDownload(request, env, id, rel, await serveR2(env, key, request, {
    notFound: 'file not found',
    downloadName: rel.split('/').pop(),
    privateCache: true,
  }));
}

/** 一次最多 30 条、单条最多 10 次（前端 lib/playStats.ts 同值）；播放桶限流默认 10 次 / 分钟 / IP。 */
const PLAY_MAX_ENTRIES = 30;
const PLAY_MAX_N = 10;

/**
 * POST /api/stats/play — 公开、无鉴权的朴素播放计数；文件须存在且可见。
 * 2026-10-09 省额度：前端攒批 {plays:[{libraryId,path,n}]}（30 秒一发，同文件合并成 n），一次请求批量计数；
 * 兼容单条 {libraryId,path}（语义不变：不存在 / 不可见 → 404）。批量时不可见 / 不存在的条目跳过不计，
 * 返回 counted；总量受 30 × 10 与限流桶双重封顶。
 */
async function apiStatsPlay(request: Request, env: Env) {
  let body: any = null;
  try {
    body = JSON.parse(new TextDecoder().decode(await readBoundedBody(request, 64 * 1024)));
  } catch (error) {
    if ((error as { status?: number }).status === 413) return json({ error: '请求内容过大' }, 413);
    body = null;
  }
  const batch = Array.isArray(body?.plays);
  const raw: any[] = batch ? body.plays : body ? [{ libraryId: body.libraryId, path: body.path, n: 1 }] : [];
  if (raw.length === 0 || raw.length > PLAY_MAX_ENTRIES) return json({ error: '参数非法' }, 422);
  const entries: { libraryId: number; path: string; n: number }[] = [];
  for (const e of raw) {
    const libraryId = Number(e?.libraryId);
    const p = typeof e?.path === 'string' ? e.path : '';
    const n = Number(e?.n);
    if (!Number.isInteger(libraryId) || p.length < 1 || p.length > 500 || p.includes('..') || !Number.isInteger(n) || n < 1 || n > PLAY_MAX_N) {
      return json({ error: '参数非法' }, 422);
    }
    entries.push({ libraryId, path: p, n });
  }
  // 2026-10-08 安全自检 M2：只给真实存在且对访问者可见的文件计数（原先任意 path 都会新插一行，
  // 未登录即可无限撑大 file_stats、随意刷播放数）
  const viewer = await sessionUser(request, env);
  const merged = new Map<string, { libraryId: number; path: string; n: number }>();
  for (const e of entries) {
    const key = `${e.libraryId}\0${e.path}`;
    const prev = merged.get(key);
    if (prev) prev.n = Math.min(PLAY_MAX_N, prev.n + e.n);
    else merged.set(key, { libraryId: e.libraryId, path: e.path, n: e.n });
  }

  const libs = new Map<number, any>();
  const pathsByLib = new Map<number, string[]>();
  for (const item of merged.values()) {
    if (!libs.has(item.libraryId)) libs.set(item.libraryId, await getLibrary(env.DB, item.libraryId));
    if (!canSeeLibrary(env, libs.get(item.libraryId), viewer)) {
      if (!batch) return json({ error: 'file not found' }, 404);
      continue;
    }
    const list = pathsByLib.get(item.libraryId);
    if (list) list.push(item.path);
    else pathsByLib.set(item.libraryId, [item.path]);
  }

  const existingKeys = new Set<string>();
  for (const [libraryId, paths] of pathsByLib) {
    const placeholders = paths.map(() => '?').join(',');
    const res = await env.DB.prepare(
      `SELECT path FROM library_files WHERE library_id = ? AND path IN (${placeholders})`,
    )
      .bind(libraryId, ...paths)
      .all<{ path: string }>();
    for (const row of res.results ?? []) {
      existingKeys.add(`${libraryId}\0${row.path}`);
    }
  }

  const stmts: D1PreparedStatement[] = [];
  let counted = 0;
  for (const [key, item] of merged) {
    if (!existingKeys.has(key)) {
      if (!batch) return json({ error: 'file not found' }, 404);
      continue;
    }
    stmts.push(
      env.DB.prepare(
        `INSERT INTO file_stats (library_id, path, plays) VALUES (?, ?, ?)
         ON CONFLICT(library_id, path) DO UPDATE SET plays = plays + ?`,
      ).bind(item.libraryId, item.path, item.n, item.n),
    );
    counted += item.n;
  }
  if (stmts.length > 0) {
    await env.DB.batch(stmts);
  }
  return json({ ok: true, counted });
}

// ── 音频流挂载点 ─────────────────────────────────────────────────────────────

/** GET /sounds/*：旧 Lasse 引用兼容，仍走普通库门禁。 */
async function serveSounds(request: Request, env: Env, url: URL) {
  const rel = safeRelPath(url.pathname.slice('/sounds/'.length));
  if (!rel) return json({ error: 'sound not found' }, 404);
  if (rel.startsWith(STABLE_INDEX_PREFIX)) return serveStable(request, env, rel);
  const lib = await getLegacySoundLibrary(env.DB);
  if (!canSeeLibrary(env, lib, await sessionUser(request, env)) ||
      !(await queryOne(env.DB, SQL_FILE_EXISTS, [(lib as any).id, rel]))) return json({ error: 'sound not found' }, 404);
  return serveR2(env, libraryFileKey(lib as any, rel), request, { notFound: 'sound not found', privateCache: true });
}

/** 搜索与下载使用带前缀的 DB 路径，音频本体仍由静态资源托管。 */
async function serveStable(request: Request, env: Env, rel: string, download = false) {
  const path = rel.slice(STABLE_INDEX_PREFIX.length);
  if (!OFFICIAL_STABLE_SOUNDS.some((s) => s.path === path)) return json({ error: 'sound not found' }, 404);
  const assetUrl = new URL(STABLE_BASE_URL + '/' + path.split('/').map(encodeURIComponent).join('/'), request.url);
  const res = await env.ASSETS.fetch(new Request(assetUrl, request));
  if (!download || !res.ok) return res;
  const headers = new Headers(res.headers);
  const name = path.split('/').pop()!;
  headers.set('Content-Disposition', `attachment; filename="${name}"`);
  return new Response(res.body, { status: res.status, headers });
}

/** GET /sounds-extra/* → R2 extra/（官方 overlay，对应 DATA_DIR/official-extra） */
async function serveSoundsExtra(request: Request, env: Env, url: URL) {
  const rel = safeRelPath(url.pathname.slice('/sounds-extra/'.length));
  if (!rel) return json({ error: 'sound not found' }, 404);
  const lib = await getSystemLibrary(env.DB);
  if (!lib || !canSeeLibrary(env, lib, await sessionUser(request, env)) ||
      !await queryOne(env.DB, SQL_FILE_EXISTS, [lib.id, LEGACY_EXTRA_PREFIX + rel])) {
    return json({ error: 'sound not found' }, 404, { 'Cache-Control': 'private, no-store' });
  }
  return serveR2(env, `extra/${rel}`, request, { notFound: 'sound not found', privateCache: true });
}

/** GET /community/:id/* → R2 community/<id>/（社区库音频流，index.mjs:101） */
async function serveCommunity(request: Request, env: Env, url: URL, m: RegExpExecArray) {
  const id = m[1];
  if (!/^\d+$/.test(id)) return json({ error: 'library not found' }, 404);
  const lib = await getLibrary(env.DB, Number(id));
  // 2026-10-08 安全自检 H1：私有 / 下架 / 待审库的音频只给库主或管理员（原先任何人可流式取走，下架形同虚设）
  if (!lib || !canSeeLibrary(env, lib, await sessionUser(request, env))) {
    return json({ error: 'library not found' }, 404);
  }
  const rest = (m[2] ?? '').replace(/^\//, '');
  const rel = safeRelPath(rest);
  if (!rel) return json({ error: 'file not found' }, 404);
  if (!(await queryOne(env.DB, SQL_FILE_EXISTS, [Number(id), rel]))) return json({ error: 'file not found' }, 404);
  if ((lib as any).is_system && rel.startsWith(STABLE_INDEX_PREFIX)) return serveStable(request, env, rel);
  return serveR2(env, libraryFileKey(lib as any, rel), request, {
    notFound: 'file not found',
    privateCache: true,
  });
}

/** Origin 的主机与请求 Host 头一致，且 HTTPS 请求必须同协议（防降级跨站；仅本地 HTTP 开发代理放宽）。 */
function sameHost(origin: string, host: string | null, requestProtocol: string): boolean {
  if (!host) return false;
  try {
    const parsed = new URL(origin);
    if (parsed.host !== host) return false;
    if (requestProtocol === 'https:') return parsed.protocol === 'https:';
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

// ── 限流（2026-10-08 安全自检 M1）──────────────────────────────────────────────

/** 内容创建类写操作：评论 / 评分 / 举报 / 推荐 / 试听板 / 建库 / 发版本 / 文件标签 / 上传扫描与分片开始。 */
const CONTENT_ROUTES = [
  /^\/api\/events\/media$/,
  /^\/api\/editor\/transfers$/,
  /^\/api\/uploads\/scan$/,
  /^\/api\/uploads\/multipart\/create$/,
  /^\/api\/libraries$/,
  /^\/api\/libraries\/[^/]+\/(?:comments|rating|versions)$/,
  /^\/api\/libraries\/[^/]+\/file\/(?:add|replace|rename)$/,
  /^\/api\/libraries\/[^/]+\/files\/organize$/,
  /^\/api\/events\/posts\/[a-z0-9_-]+\/(?:comments|review\/submissions)$/,
  /^\/api\/events\/newcomer\/submissions$/,
  /^\/api\/mod-queues\/by-user\/[^/]+\/submissions$/,
  /^\/api\/reports$/,
  /^\/api\/recommendations$/,
  /^\/api\/boards$/,
  /^\/api\/files\/tag$/,
];

/**
 * 写操作限流（D1 固定窗口，见 rateLimit.ts）：登录用户按账号、未登录按 IP（CF-Connecting-IP）计；
 * 内容创建再过一道更严的配额；播放计数单独按 IP；逐片上传使用独立配额。超额 429 + Retry-After。
 */
async function rateLimit(request: Request, env: Env, path: string, method: string): Promise<Response | null> {
  if ((method === 'GET' || method === 'HEAD') && /^\/api\/editor\/skins(?:\/|$)/.test(path) && rateLimitsEnabled(env)) {
    const user = await sessionUser(request, env);
    const who = user ? `u:${user.id}` : `ip:${request.headers.get('CF-Connecting-IP') ?? 'unknown'}`;
    return await hit(env, path.startsWith('/api/editor/skins/blobs/') ? 'discussionBlob' : 'search', who) ? null : json({ error: '皮肤读取太频繁，请稍后再试' }, 429, { 'Retry-After': '60', 'Cache-Control': 'private, no-store' });
  }
  if ((method === 'GET' || method === 'HEAD') && path.startsWith('/api/workshop/') && rateLimitsEnabled(env)) {
    const user = await sessionUser(request, env);
    const who = user ? `u:${user.id}` : `ip:${request.headers.get('CF-Connecting-IP') ?? 'unknown'}`;
    return (await hit(env, path.startsWith('/api/workshop/blobs/') ? 'discussionBlob' : 'search', who)) ? null : json({ error: '工程读取太频繁，请稍后再试' }, 429, { 'Retry-After': '60', 'Cache-Control': 'private, no-store' });
  }
  if ((method === 'GET' || method === 'HEAD') && /^\/api\/live\/rooms\/[^/]+\/status$/.test(path) && rateLimitsEnabled(env)) {
    const user = await sessionUser(request, env);
    const who = user ? `u:${user.id}` : `ip:${request.headers.get('CF-Connecting-IP') ?? 'unknown'}`;
    return (await hit(env, 'search', who))
      ? null
      : json({ error: '房间状态查询太频繁，请稍后再试' }, 429, { 'Retry-After': '60', 'Cache-Control': 'private, no-store' });
  }
  if ((method === 'GET' || method === 'HEAD') && /^\/api\/live\/rooms\/[^/]+\/blobs\/[^/]+$/.test(path) && rateLimitsEnabled(env)) {
    return (await hit(env, 'discussionBlob', `ip:${request.headers.get('CF-Connecting-IP') ?? 'unknown'}`))
      ? null
      : json({ error: '读取直播资源太频繁，请稍后再试' }, 429, { 'Retry-After': '60', 'Cache-Control': 'private, no-store' });
  }
  if ((method === 'GET' || method === 'HEAD') && path === '/api/editor/recipients' && rateLimitsEnabled(env)) {
    const user = await sessionUser(request,env);
    const who = user ? `u:${user.id}` : `ip:${request.headers.get('CF-Connecting-IP') ?? 'unknown'}`;
    return (await hit(env,'search',who)) ? null : json({error:'查找太频繁，请稍后再试'},429,{'Retry-After':'60'});
  }
  if (method === 'GET' && (path === '/api/events/ws' || /^\/api\/live\/rooms\/[^/]+\/ws$/.test(path)) && rateLimitsEnabled(env)) {
    return (await hit(env, 'write', `ip:${request.headers.get('CF-Connecting-IP') ?? 'unknown'}`))
      ? null
      : json({ error: '连接太频繁，请稍后再试' }, 429, { 'Retry-After': '60' });
  }
  if ((method === 'GET' || method === 'HEAD') && (path === '/api/auth/osu/callback' || path === '/api/auth/osu') && rateLimitsEnabled(env)) {
    const ip = request.headers.get('CF-Connecting-IP') ?? 'unknown';
    const scope = path === '/api/auth/osu/callback' ? 'callback' : 'start';
    return (await hit(env, 'auth', `${scope}:ip:${ip}`))
      ? null
      : json({ error: '登录请求太频繁，请稍后再试' }, 429, { 'Retry-After': '60', 'Cache-Control': 'private, no-store' });
  }
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return null;
  if (!path.startsWith('/api/')) return null;
  if (!rateLimitsEnabled(env)) return null;
  const ip = request.headers.get('CF-Connecting-IP') ?? 'unknown';
  const tooMany = () => json({ error: '操作太频繁，请稍后再试' }, 429, { 'Retry-After': '60' });
  if (path === '/api/stats/play') return (await hit(env, 'play', `ip:${ip}`)) ? null : tooMany();
  if (method === 'POST' && path === '/api/mascot/chat') {
    const subject = await sessionSubjectForStatus(request, env);
    if (subject) {
      const deny = statusGuard(subject);
      if (deny) return deny;
      return (await hit(env, 'mascotUser', `u:${(subject as any).id}`))
        ? null
        : json({ error: '问太快了，歇会儿再聊。' }, 429, { 'Retry-After': '60' });
    }
    return (await hit(env, 'mascotGuest', `ip:${ip}`))
      ? null
      : json({ error: '问太快了，歇会儿再聊（登录后额度更高）。' }, 429, { 'Retry-After': '60' });
  }
  const user = await sessionUser(request, env);
  const who = user ? `u:${(user as any).id}` : `ip:${ip}`;
  // 编辑器云端保存与直播临时资产上传单独一个桶（一次可能有上百个音效文件），不占普通写操作配额
  if (
    (method === 'PUT' && (path.startsWith('/api/editor/blobs/') || path.startsWith('/api/workshop/blobs/') || path.startsWith('/api/editor/skins/blobs/') || /^\/api\/live\/rooms\/[^/]+\/blobs\/[^/]+$/.test(path))) ||
    (method === 'POST' && /^\/api\/live\/rooms\/[^/]+\/blobs\/batch$/.test(path))
  ) {
    return (await hit(env, 'editor', who)) ? null : tooMany();
  }
  if (path === '/api/uploads/multipart/part') return (await hit(env, 'multipart', who)) ? null : tooMany();
  if (CONTENT_ROUTES.some((re) => re.test(path)) && !(await hit(env, 'content', who))) return tooMany();
  return (await hit(env, 'write', who)) ? null : tooMany();
}

// ── 路由 ─────────────────────────────────────────────────────────────────────


function safeDecodePathParam(raw: string): string | null {
  try {
    return decodeURIComponent(raw);
  } catch {
    return null;
  }
}

async function handle(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname;
  const method = request.method;

  let m: RegExpExecArray | null;

  // 2026-10-08 安全自检 L2：写操作带了外站 Origin（含 "null"）一律拒绝——CSRF 纵深防御
  // （会话 cookie 已是 SameSite=Lax；脚本 / 命令行请求不带 Origin，不受影响）
  if (method !== 'GET' && method !== 'HEAD' && method !== 'OPTIONS' && path.startsWith('/api/')) {
    const origin = request.headers.get('Origin');
    if (origin !== null && origin !== url.origin && !sameHost(origin, request.headers.get('Host'), url.protocol)) {
      return json({ error: '跨站请求已拒绝' }, 403);
    }
  }

  const limited = await rateLimit(request, env, path, method);
  if (limited) return limited;
  if (/^\/api\/events\/(?:posts|media|manageable-reviews)(?:\/|$)/.test(path)) return eventPostsRoute(request, env, path);

  // 独立公开读取不等待文件计数、库分类或版本表的无关初始化。
  // 推荐自己的 comment 补列兼容检查仍在下方；库读取、其他路由及全部写操作保持原门槛。
  const independentRead =
    path.startsWith('/api/live/') ||
    ((method === 'GET' || method === 'HEAD') &&
      (path === '/api/health' ||
        path === '/api/health/ready' ||
        path === '/api/changelog' ||
        path === '/api/recommendations' ||
        path === '/api/beatmaps/search' ||
        path.startsWith('/api/desktop/')));
  if (!independentRead) {
    // 文件数初始化失败仍回退实时计数；下次请求再试（见 fileCounts.ts）。
    if (path.startsWith('/api/')) await ensureFileCounts(env.DB).catch((err) => console.error('[worker] fileCounts schema', err));
    if (path.startsWith('/api/') || path.startsWith('/sounds/') || path.startsWith('/sounds-extra/') || path.startsWith('/community/')) {
      await ensureLibraryClassification(env.DB);
      await ensureRevisionSchema(env.DB);
    }
  }
  // 推荐语列（2026-10-12）：推荐的列表 / 新建 / 修改都会读写 comment，先确保列已补上。
  if (path === '/api/recommendations' || path.startsWith('/api/recommendations/') || path.startsWith('/api/users/')) {
    await ensureRecommendationComment(env.DB);
  }

  if (method === 'GET' || method === 'HEAD') {
    if(path==='/api/admin/sound-contents/maintenance') return apiSoundMaintenance(request,env);
    if ((m=/^\/api\/libraries\/(\d+)\/revisions\/([^/]+)(\/file)?$/.exec(path))) return apiRevisionRead(request,env,url,m[1],m[2],!!m[3]);
    // 精确路由先匹配，再处理参数路由。
    if (path === '/api/health') return json({ ok: true });
    if (path === '/api/health/ready') return readiness(env);
    if (path === '/api/changelog') return apiChangelog(request, env);
    if (path === '/api/desktop/frontend/latest.json') return apiDesktopFrontendOtaLatest(request, env);
    if ((m = /^\/api\/desktop\/frontend\/download\/v([^/]+)\/([^/]+)$/.exec(path))) {
      return apiDesktopFrontendOtaDownload(m[1], m[2], (key, downloadName) =>
        serveR2(env, key, request, { notFound: '前端热更包不存在', downloadName }),
      );
    }
    if (path === '/api/desktop/latest') return apiDesktopLatest(env);
    if (path === '/api/desktop/updater/latest.json') return apiDesktopUpdaterLatest(request, env);
    if (path === '/api/desktop/download') return apiDesktopDownloadLatest(request, env);
    if ((m = /^\/api\/desktop\/download\/v([^/]+)\/([^/]+)$/.exec(path))) {
      return apiDesktopDownloadVersion(m[1], m[2], (key, downloadName) =>
        serveR2(env, key, request, { notFound: '安装包不存在', downloadName }),
      );
    }
    if (path === '/api/sounds') return dataEndpoint(request, env, 'audio.json', 'npm run scan');
    if (path === '/api/tree') return dataEndpoint(request, env, 'tree.json', 'npm run scan');
    // 公开设置：5 分钟缓存（浏览器 + 边缘；管理员改设置时清边缘）
    if (path === '/api/settings') return json(await getPublicSettings(env.DB), 200, { 'Cache-Control': 'public, max-age=300, s-maxage=300' });
    // auth（阶段 2）
    if (path === '/api/auth/osu') return apiAuthOsu(request, env);
    if (path === '/api/auth/osu/callback') return apiAuthOsuCallback(request, env, url);
    if (path === '/api/auth/desktop/request') return apiDesktopRequest(request, env);
    if (typeof __OSL_DEV_AUTH__ !== 'undefined' && __OSL_DEV_AUTH__ && path === '/api/auth/mock') return apiAuthMock(request, env, url);
    if (path === '/api/me') return apiMe(request, env);
    if (path === '/api/download') return apiDownload(request, env, url);
    // 社交「我的」列表（需在 /api/libraries/:id 之前精确匹配）
    if (path === '/api/favorites/mine') return apiFavoritesMine(request, env, url);
    if (path === '/api/follows/mine') return apiFollowsMine(request, env);
    if (path === '/api/notifications/preferences') return apiNotificationPrefsGet(request, env);
    if (path === '/api/notifications') return apiNotifications(request, env);
    if (path === '/api/boards/mine') return apiBoardsMine(request, env);
    if ((m = /^\/api\/beatmapset\/(\d+)\/difficulties$/.exec(path))) return apiBeatmapsetDifficulties(request, env, m[1]);
    if (path === '/api/recommendations') return apiRecommendationsList(request, env, url);
    if (path === '/api/libraries') return apiLibraries(request, env, url);
    if (path === '/api/libraries/mine') return apiLibrariesMine(request, env);
    if (path === '/api/search') return apiSearch(request, env, url);
    if (path === '/api/beatmaps/search') return apiOfficialBeatmapSearch(request, env);

    if ((m = /^\/api\/libraries\/([^/]+)\/file\/download$/.exec(path))) {
      return apiLibraryFileDownload(request, env, url, m[1]);
    }
    if ((m = /^\/api\/libraries\/([^/]+)\/download\.zip$/.exec(path))) {
      return apiLibraryDownloadZip(request, env, m[1], ctx);
    }
    if ((m = /^\/api\/libraries\/([^/]+)\/versions$/.exec(path))) {
      return apiLibraryVersions(request, env, m[1]);
    }
    if ((m = /^\/api\/libraries\/([^/]+)\/comments$/.exec(path))) {
      return apiLibraryComments(request, env, m[1]);
    }
    if ((m = /^\/api\/libraries\/([^/]+)\/cover$/.exec(path))) {
      return apiCoverGet(request, env, m[1]);
    }
    if ((m = /^\/api\/libraries\/([^/]+)$/.exec(path))) {
      return apiLibraryDetail(request, env, m[1]);
    }
    if ((m = /^\/api\/users\/([^/]+)\/beatmaps$/.exec(path))) return apiUserBeatmaps(request, env, m[1]);
    if ((m = /^\/api\/users\/([^/]+)\/beatmap-counts$/.exec(path))) return apiUserBeatmapCounts(request, env, m[1]);
    if ((m = /^\/api\/users\/([^/]+)$/.exec(path))) {
      return apiUserProfile(request, env, m[1]);
    }
    // Mod Queue（公开大厅、我的配置、个人队列详情与 .osz 下载）
    if (path === '/api/events/newcomer') return apiNewcomerEventGet(request, env);
    if ((m = /^\/api\/events\/newcomer\/submissions\/([^/]+)\/osz$/.exec(path))) {
      return apiNewcomerEventSubmissionOszGet(request, env, m[1]);
    }
    if (path === '/api/mod-queues') return apiModQueuesList(request, env);
    if (path === '/api/mod-queues/me') return apiModQueueMeGet(request, env);
    if ((m = /^\/api\/mod-queues\/by-user\/([^/]+)$/.exec(path))) return apiModQueueByUser(request, env, m[1]);
    if ((m = /^\/api\/mod-queues\/submissions\/([^/]+)\/cover$/.exec(path))) {
      return apiModQueueSubmissionCoverGet(request, env, m[1]);
    }
    if ((m = /^\/api\/mod-queues\/submissions\/([^/]+)\/osz$/.exec(path))) {
      return apiModQueueSubmissionOszGet(request, env, m[1]);
    }
    // 协同直播房间（状态查询 + WS 升级 + 临时 R2 资源读取）
    if ((m = /^\/api\/live\/rooms\/([^/]+)\/status$/.exec(path))) return apiLiveRoomStatus(request, env, m[1]);
    if ((m = /^\/api\/live\/rooms\/([^/]+)\/ws$/.exec(path))) return apiLiveRoomWs(request, env, m[1]);
    if (path === '/api/events/ws') return apiSiteEventsWs(request, env);
    if ((m = /^\/api\/live\/rooms\/([^/]+)\/blobs\/([^/]+)$/.exec(path))) return apiLiveBlobGet(request, env, m[1], m[2]);
    // 编辑器云端保存（2026-10-08，editorSaves.ts：只给本人）
    if (path === '/api/editor/recipients') return apiEditorRecipients(request,env);
    if (path === '/api/editor/transfers') return apiEditorTransfersList(request,env);
    if ((m = /^\/api\/editor\/transfers\/([^/]+)\/blobs\/([^/]+)$/.exec(path))) return apiEditorTransferBlobGet(request,env,m[1],m[2]);
    if (path === '/api/editor/saves') return apiEditorSavesList(request, env);
    if (path === '/api/editor/skins') return apiEditorSkinsList(request, env);
    if ((m = /^\/api\/editor\/skins\/blobs\/([^/]+)$/.exec(path))) return apiSkinBlobGet(request, env, m[1]);
    if ((m = /^\/api\/editor\/skins\/([^/]+)$/.exec(path))) return apiEditorSkinGet(request, env, m[1]);
    if (path === '/api/workshop/projects') return apiWorkshopProjectsList(request, env);
    if ((m = /^\/api\/workshop\/projects\/([^/]+)$/.exec(path))) return apiWorkshopProjectGet(request, env, m[1]);
    if ((m = /^\/api\/workshop\/blobs\/([^/]+)$/.exec(path))) return apiWorkshopBlobGet(request, env, m[1]);
    if ((m = /^\/api\/editor\/saves\/([^/]+)\/meta$/.exec(path))) return apiEditorSaveMeta(request, env, m[1]);
    if ((m = /^\/api\/editor\/saves\/([^/]+)$/.exec(path))) return apiEditorSaveGet(request, env, m[1]);
    if ((m = /^\/api\/editor\/blobs\/([^/]+)$/.exec(path))) return apiEditorBlobGet(request, env, m[1]);

    // 管理后台只读端点（admin.mjs + adminOps.mjs）
    if (path === '/api/admin/logs') return apiAdminLogs(request, env, url);
    if (path === '/api/admin/dashboard') return apiAdminDashboard(request, env);
    if (path === '/api/admin/users') return apiAdminUsers(request, env, url);
    if (path === '/api/admin/settings') return apiAdminSettingsGet(request, env);
    if (path === '/api/admin/libraries') return apiAdminLibraries(request, env, url);
    if (path === '/api/admin/files') return apiAdminFiles(request, env, url);
    if (path === '/api/admin/review') return apiAdminReviewList(request, env);
    if (path === '/api/admin/reports') return apiAdminReports(request, env, url);
    if (path === '/api/admin/comments') return apiAdminComments(request, env, url);
    if (path === '/api/admin/storage') return apiAdminStorage(request, env);
    if (path === '/api/admin/operations') return apiOperations(request, env);
    if (path === '/api/admin/backup') return apiAdminBackup(request, env);
    if (path === '/api/admin/changelog') return apiAdminChangelogList(request, env);
    if (path === '/api/admin/desktop/latest') return apiAdminDesktopLatest(request, env);

    // 音频静态挂载点（与原 Express 相同的 URL 前缀）
    if (path === '/sounds' || path.startsWith('/sounds/')) return serveSounds(request, env, url);
    if (path.startsWith('/sounds-extra/')) return serveSoundsExtra(request, env, url);
    if ((m = /^\/community\/([^/]+)(\/.*)?$/.exec(path))) {
      return serveCommunity(request, env, url, m);
    }

    // 其余 GET：静态资产 + SPA fallback（API 前缀除外）
    if (!path.startsWith('/api/')) {
      const res = await env.ASSETS.fetch(request);
      if (res.status !== 404) return res;
      // SPA fallback → index.html（wrangler.toml 也配了 not_found_handling，双保险）
      return env.ASSETS.fetch(new Request(new URL('/index.html', request.url), request));
    }
  }

  if (method === 'POST') {
    if (path === '/api/mascot/chat') return apiMascotChat(request, env);
    if (path === '/api/events/ticket') return apiSiteEventsTicket(request, env);
    if (path === '/api/stats/play') return apiStatsPlay(request, env);
    if (path === '/api/auth/desktop/start') return apiDesktopStart(request, env);
    if (path === '/api/auth/desktop/confirm') return apiDesktopConfirm(request, env);
    if (path === '/api/auth/desktop/exchange') return apiDesktopExchange(request, env);
    if (path === '/api/auth/logout') return apiAuthLogout(request, env);
    if (path === '/api/libraries') return apiCreateLibrary(request, env);
    if (path === '/api/favorites/toggle') return apiFavoriteToggle(request, env);
    if (path === '/api/follows/toggle') return apiFollowToggle(request, env);
    if (path === '/api/notifications/read') return apiNotificationsRead(request, env);
    if (path === '/api/boards') return apiBoardCreate(request, env);
    if (path === '/api/files/tag') return apiFileTagAdd(request, env);
    if (path === '/api/recommendations') return apiRecommendationCreate(request, env);
    if ((m = /^\/api\/mod-queues\/by-user\/([^/]+)\/submissions$/.exec(path))) {
      return apiModQueueSubmit(request, env, m[1]);
    }
    if (path === '/api/reports') return apiReportCreate(request, env);
    if (path === '/api/editor/blobs/check') return apiEditorBlobsCheck(request, env);
    if (path === '/api/workshop/blobs/check') return apiEditorBlobsCheck(request, env);
    if (path === '/api/workshop/projects') return apiWorkshopProjectCreate(request, env);
    if (path === '/api/live/rooms') return apiLiveRoomCreate(request, env);
    if ((m = /^\/api\/live\/rooms\/([^/]+)\/ticket$/.exec(path))) return apiLiveRoomTicket(request, env, m[1]);
    if ((m = /^\/api\/live\/rooms\/([^/]+)\/blobs\/check$/.exec(path))) return apiLiveBlobsCheck(request, env, m[1]);
    if ((m = /^\/api\/live\/rooms\/([^/]+)\/blobs\/batch$/.exec(path))) return apiLiveBlobsBatchPut(request, env, m[1]);
    if (path === '/api/editor/transfers') return apiEditorTransferCreate(request,env);
    if ((m = /^\/api\/editor\/transfers\/([^/]+)\/accept$/.exec(path))) return apiEditorTransferAccept(request,env,m[1]);
    if ((m = /^\/api\/editor\/transfers\/([^/]+)\/(complete|reject)$/.exec(path))) return apiEditorTransferRespond(request,env,m[1],m[2] as 'complete'|'reject');
    if (path === '/api/editor/saves') return apiEditorSaveCreate(request, env, ctx);
    if (path === '/api/editor/skins') return apiEditorSkinCreate(request, env);
    if (path === '/api/editor/skins/blobs/check') return apiSkinBlobsCheck(request, env);
    if ((m = /^\/api\/libraries\/([^/]+)\/rating$/.exec(path))) return apiRating(request, env, m[1]);
    if ((m = /^\/api\/libraries\/([^/]+)\/comments$/.exec(path))) {
      return apiCommentPost(request, env, m[1]);
    }
    if ((m = /^\/api\/libraries\/([^/]+)\/cover$/.exec(path))) {
      return apiCoverPost(request, env, m[1]);
    }
    if ((m = /^\/api\/libraries\/([^/]+)\/file\/replace$/.exec(path))) return apiOwnerFileReplace(request, env, m[1]);
    if ((m = /^\/api\/libraries\/([^/]+)\/file\/rename$/.exec(path))) return apiOwnerFileRename(request, env, m[1]);
    if ((m = /^\/api\/libraries\/([^/]+)\/file\/add$/.exec(path))) return apiOwnerFileAdd(request, env, m[1]);
    if ((m = /^\/api\/libraries\/([^/]+)\/files\/organize$/.exec(path))) return apiOwnerFilesOrganize(request, env, m[1]);
    if ((m = /^\/api\/libraries\/([^/]+)\/versions\/([^/]+)\/restore$/.exec(path))) {
      return apiRestoreVersion(request, env, m[1], m[2]);
    }
    if ((m = /^\/api\/libraries\/([^/]+)\/versions$/.exec(path))) {
      return apiCreateVersion(request, env, m[1]);
    }
    // zip 上传管线（阶段 3）
    if (path === '/api/uploads/scan') return apiUploadScan(request, env);
    if (path === '/api/events/newcomer/reviewers') return apiNewcomerEventReviewerAdd(request, env);
    if (path === '/api/events/newcomer/submissions') return apiNewcomerEventSubmit(request, env);
    if (path === '/api/uploads/multipart/create') return apiMultipartCreate(request, env);
    if (path === '/api/uploads/multipart/part') return apiMultipartPart(request, env, url);
    if (path === '/api/uploads/multipart/complete') return apiMultipartComplete(request, env);
    if (path === '/api/uploads/multipart/abort') return apiMultipartAbort(request, env);
    // 管理后台写端点
    if ((m = /^\/api\/admin\/users\/([^/]+)\/role$/.exec(path))) {
      return apiAdminUserRole(request, env, m[1]);
    }
    if ((m = /^\/api\/admin\/users\/([^/]+)\/status$/.exec(path))) {
      return apiAdminUserStatus(request, env, m[1]);
    }
    if ((m = /^\/api\/admin\/libraries\/([^/]+)\/status$/.exec(path))) {
      return apiAdminLibraryStatus(request, env, m[1]);
    }
    if (path === '/api/admin/files/replace') return apiAdminFileReplace(request, env);
    if (path === '/api/admin/files/regen') return apiAdminFileRegen(request, env);
    if ((m = /^\/api\/admin\/review\/([^/]+)$/.exec(path))) {
      return apiAdminReviewAction(request, env, m[1]);
    }
    if ((m = /^\/api\/admin\/reports\/([^/]+)$/.exec(path))) {
      return apiAdminReportAction(request, env, m[1]);
    }
    if ((m = /^\/api\/admin\/comments\/([^/]+)\/status$/.exec(path))) {
      return apiAdminCommentStatus(request, env, m[1]);
    }
    if (path === '/api/admin/official/files') return apiAdminOfficialUpload(request, env);
    if (path === '/api/admin/changelog') return apiAdminChangelogCreate(request, env);
    if ((m = /^\/api\/admin\/changelog\/([^/]+)\/restore$/.exec(path))) {
      const id = safeDecodePathParam(m[1]);
      if (id === null) return json({ error: '无效的更新日志 ID' }, 400);
      return apiAdminChangelogRestore(request, env, id);
    }
    if (path === '/api/admin/backup') return apiAdminBackup(request, env);
    if (path === '/api/admin/storage/clean-tmp') return apiAdminCleanTmp(request, env);
    if (path === '/api/admin/operations') return apiOperations(request, env);
    if (path === '/api/admin/reindex') return apiAdminReindex(request, env);
    if (path === '/api/admin/backup/restore') return apiAdminBackupRestore(request, env);
  }

  if (method === 'PUT') {
    if (path === '/api/notifications/preferences') return apiNotificationPrefsPut(request, env);
    if (path === '/api/events/newcomer/config') return apiNewcomerEventConfigPut(request, env);
    if (path === '/api/mod-queues/me') return apiModQueueMePut(request, env);
    if (path === '/api/admin/settings') {
      const res = await apiAdminSettingsPut(request, env);
      if (res.ok) await purgeEdge(url.origin, ['/api/settings']); // 公开设置的边缘缓存（本节点）
      return res;
    }
    if ((m = /^\/api\/admin\/changelog\/([^/]+)$/.exec(path))) {
      const id = safeDecodePathParam(m[1]);
      if (id === null) return json({ error: '无效的更新日志 ID' }, 400);
      return apiAdminChangelogUpdate(request, env, id);
    }
    if ((m = /^\/api\/editor\/blobs\/([^/]+)$/.exec(path))) return apiEditorBlobPut(request, env, m[1]);
    if ((m = /^\/api\/workshop\/blobs\/([^/]+)$/.exec(path))) return apiWorkshopBlobPut(request, env, m[1]);
    if ((m = /^\/api\/editor\/skins\/blobs\/([^/]+)$/.exec(path))) return apiSkinBlobPut(request, env, m[1]);
    if ((m = /^\/api\/live\/rooms\/([^/]+)\/blobs\/([^/]+)$/.exec(path))) return apiLiveBlobPut(request, env, m[1], m[2]);
  }

  if (method === 'PATCH') {
    if ((m = /^\/api\/events\/newcomer\/submissions\/([^/]+)$/.exec(path))) return apiNewcomerEventSubmissionPatch(request, env, m[1]);
    if ((m = /^\/api\/events\/newcomer\/reviewers\/([^/]+)$/.exec(path))) return apiNewcomerEventReviewerPatch(request, env, m[1]);
    if (path === '/api/me') return apiPatchMe(request, env);
    if ((m = /^\/api\/mod-queues\/submissions\/([^/]+)$/.exec(path))) {
      return apiModQueueSubmissionPatch(request, env, m[1]);
    }
    if ((m = /^\/api\/libraries\/([^/]+)$/.exec(path))) return apiPatchLibrary(request, env, m[1]);
    if ((m = /^\/api\/recommendations\/([^/]+)$/.exec(path))) return apiRecommendationPatch(request, env, m[1]);
  }

  if (method === 'DELETE') {
    if ((m = /^\/api\/events\/newcomer\/submissions\/([^/]+)$/.exec(path))) return apiNewcomerEventSubmissionDelete(request, env, m[1]);
    if ((m = /^\/api\/events\/newcomer\/reviewers\/([^/]+)$/.exec(path))) return apiNewcomerEventReviewerDelete(request, env, m[1]);
    if ((m = /^\/api\/live\/rooms\/([^/]+)$/.exec(path))) return apiLiveRoomClose(request, env, m[1]);
    if ((m=/^\/api\/uploads\/([0-9a-f-]{36})$/i.exec(path))) return apiUploadCancel(request,env,m[1]);
    if ((m=/^\/api\/libraries\/(\d+)\/revisions\/([0-9a-f-]{36})$/i.exec(path))) return apiRevisionCancel(request,env,m[1],m[2]);
    if ((m = /^\/api\/comments\/([^/]+)$/.exec(path))) return apiCommentDelete(request, env, m[1]);
    if ((m = /^\/api\/boards\/([^/]+)$/.exec(path))) return apiBoardDelete(request, env, m[1]);
    if (path === '/api/files/tag') return apiFileTagDelete(request, env);
    if ((m = /^\/api\/libraries\/([^/]+)\/file$/.exec(path))) return apiOwnerFileDelete(request, env, m[1]);
    if ((m = /^\/api\/recommendations\/([^/]+)$/.exec(path))) {
      return apiRecommendationDelete(request, env, m[1]);
    }
    if ((m = /^\/api\/mod-queues\/submissions\/([^/]+)$/.exec(path))) {
      return apiModQueueSubmissionDelete(request, env, m[1]);
    }
    if ((m = /^\/api\/libraries\/([^/]+)$/.exec(path))) return apiDeleteLibrary(request, env, m[1]);
    if (path === '/api/editor/saves' || /^\/api\/editor\/files\/[^/]+$/.test(path)) return apiEditorFileDelete(request, env, ctx);
    if ((m = /^\/api\/editor\/saves\/([^/]+)$/.exec(path))) return apiEditorSaveDelete(request, env, m[1], ctx);
    if ((m = /^\/api\/workshop\/projects\/([^/]+)$/.exec(path))) return apiWorkshopProjectDelete(request, env, m[1]);
    if ((m = /^\/api\/editor\/skins\/([^/]+)$/.exec(path))) return apiEditorSkinDelete(request, env, m[1]);
    // 管理后台删除端点
    if (path === '/api/admin/files') return apiAdminFileDelete(request, env);
    if ((m = /^\/api\/admin\/comments\/([^/]+)$/.exec(path))) {
      return apiAdminCommentDelete(request, env, m[1]);
    }
    if (path === '/api/admin/official/files') return apiAdminOfficialDelete(request, env);
    if ((m = /^\/api\/admin\/changelog\/([^/]+)$/.exec(path))) {
      const id = safeDecodePathParam(m[1]);
      if (id === null) return json({ error: '无效的更新日志 ID' }, 400);
      return apiAdminChangelogDelete(request, env, id);
    }
  }

  if(method==='POST' && path==='/api/admin/sound-contents/maintenance') return apiSoundMaintenance(request,env);
  // 已迁移的路由之外均不存在；退役功能也不进入写处理器。
  return json({ error: 'not found' }, 404);
}

/**
 * 统一安全响应头（已存在的同名头不覆盖）。头的内容在 securityHeaders.ts——静态资源不再经过 Worker
 * （2026-10-09，wrangler.toml run_worker_first 路径列表），它们由构建写出的 dist/_headers 加同一组头。
 */
function withSecurityHeaders(res: Response): Response {
  // WebSocket 101 升级响应带有只读 webSocket 属性，不能用 new Response 重新包装。
  if (res.status === 101 || (res as unknown as { webSocket?: unknown }).webSocket) return res;
  const h = new Headers(res.headers);
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) if (!h.has(k)) h.set(k, v);
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers: h });
}

export default {
  async scheduled(_event: ScheduledController, env: Env, ctx: ExecutionContext) {
    const rawEnv=env;
    env={...env,SOUNDS:createSharedSoundBucket(env,{
      onBeforeStored:key=>invalidateMutableSoundMetadata(rawEnv.DB,key),
      onStored:(key,sha256,size)=>recordStoredSound(rawEnv,key,sha256,size),
    })};
    ctx.waitUntil((async()=>{
      const failures = new Set<string>();
      let sessions = 0;
      try {
        await ensureLibraryClassification(env.DB);
        await ensureRevisionSchema(env.DB);
        await ensureEditorSchema(env.DB);
        for(const cleanup of [cleanupDesktopAuth,cleanupExpiredMultipartSessions,cleanupExpiredScanSessions,cleanupExpiredPersistentWrites,cleanupExpiredEditorTransfers,cleanupExpiredEditorBlobs,sweepEditorOrphans,cleanupExpiredLiveRooms,cleanupExpiredModQueueOsz,cleanupExpiredNewcomerEventOsz,cleanupDeletingEventPosts,cleanupOrphanEventMedia,cleanupFailedLibraryWrites,cleanTmp]) {
          try { await cleanup(env); } catch(err) { failures.add('cleanup'); console.error('[scheduled] bounded cleanup failed',err); }
        }
        try {
          const removed = await env.DB.prepare(
            "DELETE FROM sessions WHERE token IN (SELECT token FROM sessions WHERE expires_at <= datetime('now') LIMIT 1000)",
          ).run();
          sessions = removed.meta.changes;
        } catch (err) { failures.add('sessions'); console.error('[scheduled] expired session cleanup failed', err); }
        try { await backfillBeatmapMetadata(env); }
        catch (err) { failures.add('metadata'); console.error('[scheduled] beatmap metadata sync failed', err); }
        try { await syncChangelogNotifications(env.DB, undefined, env); }
        catch (err) { failures.add('notifications'); console.error('[scheduled] changelog notification sync failed', err); }
        try { const progress=await runSoundContentBackfill(rawEnv,{includeStatus:false,onIndexed:row=>recordSoundLocation(rawEnv.DB,{
          key:row.key,sha256:row.sha256,size:row.size,libraryId:row.libraryId,path:row.path,...(row.legacy?{fileId:row.fileId}:{}),
        })}); if(progress.attempted) console.info('[scheduled] sound content indexing',JSON.stringify(progress)); }
        catch(err) { failures.add('index'); console.error('[scheduled] sound content backfill failed',err); }
      } catch (err) {
        failures.add('schema');
        console.error('[scheduled] initialization failed',err);
      }
      await recordMaintenance(env, Number(_event.scheduledTime), [...failures], sessions);
    })());
  },
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const rawEnv=env;
    env={...env,SOUNDS:createSharedSoundBucket(env,{
      onBeforeStored:key=>invalidateMutableSoundMetadata(rawEnv.DB,key),
      onStored:(key,sha256,size)=>recordStoredSound(rawEnv,key,sha256,size),
    })};
    // 边缘缓存（2026-10-09 省额度，edgeCache.ts）：公开且与访问者无关的响应命中则直接返回，不读 R2 / D1
    const cacheable = edgeCacheable(env, request, new URL(request.url).pathname);
    if (cacheable) {
      const hit = await edgeMatch(request);
      if (hit) {
        const h = new Headers(hit.headers);
        h.set('X-Edge-Cache', 'HIT');
        // 旧缓存可能早于安全策略发布；命中也补齐头，同时保留原有更严格的 CSP。
        return withSecurityHeaders(new Response(hit.body, { status: hit.status, statusText: hit.statusText, headers: h }));
      }
    }
    try {
      const res = withSecurityHeaders(await handle(request, env, ctx));
      dispatchMutationSiteEvents(ctx, env, request, res);
      if (cacheable) {
        res.headers.set('X-Edge-Cache', 'MISS');
        edgePut(ctx, request, res);
      }
      return res;
    } catch (err: any) {
      // 不泄露内部细节（2026-10-08 安全自检 M5）：仅将显式 4xx 业务错误（如并发锁 409）转为对应响应，5xx/未知异常一律返回 500 通用文案
      const status = Number(err?.status);
      if (Number.isInteger(status) && status >= 400 && status < 500) {
        return withSecurityHeaders(errorResponse(err, new URL(request.url).pathname));
      }
      return withSecurityHeaders(internalError(err, new URL(request.url).pathname));
    }
  },
};

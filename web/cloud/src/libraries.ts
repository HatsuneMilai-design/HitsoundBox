/**
 * libraries.ts — server/upload.mjs 与 server/versions.mjs 中「库管理」路由的 Worker 移植：
 *   PATCH  /api/libraries/:id                      元数据编辑（名称/标签/可见性）
 *   DELETE /api/libraries/:id                      删库（D1 显式级联 + R2 前缀清理 + 审计）
 *   POST   /api/libraries/:id/cover                封面上传（≤5MB，jpg/png 魔数校验）→ R2
 *   GET    /api/libraries/:id/cover                封面读取
 *   POST   /api/libraries/:id/versions/:v/restore  版本恢复（R2 快照驱动）
 *
 * 建库（POST /api/libraries）与版本发布（POST .../versions）在 uploads.ts
 * （zip 管线在那里，避免循环依赖）。
 */
import {
  getLibrary,
  updateLibraryMeta,
  insertVersion,
  setLibraryVersion,
  listVersions,
  insertAdminAction,
  queryAll,
  deleteFilesOfLibrary,
  insertFiles,
} from './db';
import { json, requireWriter, isAdmin, isSuperAdmin, canSeeLibrary, sessionUser, errorResponse } from './guards';
import { reviewMode } from './settings';
import { runSql } from './db';
import { LIBRARY_COVER_RE } from './libraryStorage';
import { finishLibraryDeletion } from './revisionCleanup';
import { withUserStorageInvalidation } from './quota';
import { readBoundedBody } from './bodyLimit';
import { markLibraryDeleting, captureLegacyVersion, historicalRevisionFiles, revisionIndexFiles, stageLibraryRevision, needsContentReview } from './libraryRevisions';
import { reservePersistentWrite, assertPersistentWrite, finishPersistentWrite, rollbackPersistentWrite } from './scanUploadSessions';
import { beginCoverWrite, commitCoverWrite, abandonCoverWrite, reapCoverWrite } from './coverWrites';
import type { Env } from './env';

const VERSION_RE = /^\d+\.\d+(\.\d+)?$/;
const COVER_RE = LIBRARY_COVER_RE;
const AUDIO_RE = /\.(wav|ogg|mp3)$/i;
const HTTP_URL_RE = /^https?:\/\/\S+$/i;
const COVER_MAX_BYTES = 5 * 1024 * 1024;

const fail = (status: number, message: string) => {
  const err: any = new Error(message);
  err.status = status;
  return err;
};

async function bodyJson(request: Request): Promise<any> {
  try {
    return JSON.parse(new TextDecoder().decode(await readBoundedBody(request, 64 * 1024)));
  } catch (error) {
    if ((error as { status?: number }).status === 413) throw error;
    return {};
  }
}

/** admin.mjs 的 logAdminAction：写一行审计日志（actor 为用户行或 null=system）。 */
export async function logAdminAction(
  env: Env,
  actor: any,
  action: string,
  target: any,
  detail: any = '',
) {
  await insertAdminAction(env.DB, {
    actor_id: actor?.id ?? null,
    actor_name: actor?.username ?? 'system',
    action,
    target: String(target ?? ''),
    detail: String(detail ?? ''),
  });
}

// ── R2 工具在 r2.ts（listAllKeys/deleteKeys 顶部已导入）──────────────────────

// ── 内容变更后的审核（2026-10-08 安全自检 H2）────────────────────────────────

/**
 * 发版本 / 恢复版本（库内容整体替换）后按审核规则打回待审：审核规则要求审核（reviewMode=all，或转载库）
 * 且操作者不是管理员时，verification_status → pending。原先只在建库时审一次，过审后可整库换内容。
 * 返回是否打回。
 */
export async function resubmitForReviewIfRequired(env: Env, lib: any, user: any): Promise<boolean> {
  if (!lib || lib.is_system || isAdmin(env, user)) return false;
  if ((await reviewMode(env.DB)) !== 'all' && lib.source_type !== 'reupload') return false;
  await runSql(env.DB, `UPDATE libraries SET verification_status = 'pending' WHERE id = ?`, [lib.id]);
  return true;
}

// ── 权限判定（纯函数，与原实现一致） ─────────────────────────────────────────

/** Edit-permission decision. Null when allowed. 官方库元数据冻结，管理员也不行。 */
export function canEditLibrary(env: Env, lib: any, user: any) {
  if (!user) return { status: 401, message: '请先登录' };
  if(lib.initializing) return {status:409,message:'音效库仍在创建，请稍后重试'};
  if (lib.is_system) return { status: 403, message: '官方默认音效库不可编辑' };
  if (lib.owner_id !== user.id && !isAdmin(env, user)) {
    return { status: 403, message: '只有库主或管理员可以编辑' };
  }
  return null;
}

/** Delete-permission decision. 官方库永不可删。 */
export function canDeleteLibrary(env: Env, lib: any, user: any) {
  if (!user) return { status: 401, message: '请先登录' };
  if (lib.is_system) return { status: 403, message: '官方默认音效库不可删除' };
  if (lib.owner_id !== user.id && !isAdmin(env, user)) {
    return { status: 403, message: '只有库主或管理员可以删除' };
  }
  return null;
}

// ── PATCH /api/libraries/:id ─────────────────────────────────────────────────

export async function apiPatchLibrary(request: Request, env: Env, seg: string) {
  const a = await requireWriter(request, env);
  if ('res' in a) return a.res;
  const id = Number(seg);
  const lib = Number.isInteger(id) ? await getLibrary(env.DB, id) : null;
  if (!lib) return json({ error: '音效库不存在' }, 404);
  const deny = canEditLibrary(env, lib, a.user);
  if (deny) return json({ error: deny.message }, deny.status);

  let body: { name?: unknown; tags?: unknown; visibility?: unknown } | null;
  try { body = await bodyJson(request); }
  catch (error) { return errorResponse(error, 'library.patch'); }
  const { name, tags, visibility } = body ?? {};
  const patch: any = {};
  if (name !== undefined) {
    const n = typeof name === 'string' ? name.trim() : '';
    if (n.length < 1 || n.length > 60) {
      return json({ error: '音效库名称需为 1–60 个字符' }, 422);
    }
    patch.name = n;
  }
  if (tags !== undefined) {
    patch.tags = typeof tags === 'string' ? tags.trim().slice(0, 200) : '';
  }
  if (visibility !== undefined) {
    if (visibility !== 'public' && visibility !== 'private') {
      return json({ error: 'visibility 只能是 public 或 private' }, 422);
    }
    patch.visibility = visibility;
  }
  const updated = await updateLibraryMeta(env.DB, id, patch);
  return json({ library: updated });
}

// ── DELETE /api/libraries/:id ────────────────────────────────────────────────

export async function apiDeleteLibrary(request: Request, env: Env, seg: string) {
  const a = await requireWriter(request, env);
  if ('res' in a) return a.res;
  const id = Number(seg);
  const lib = Number.isInteger(id) ? await getLibrary(env.DB, id) : null;
  if (!lib) return json({ error: '音效库不存在' }, 404);
  const deny = canDeleteLibrary(env, lib, a.user);
  if (deny) return json({ error: deny.message }, deny.status);
  if(lib.initializing===1 || await env.DB.prepare("SELECT id FROM library_revisions WHERE library_id=? AND state IN ('staging','pending','maintenance')").bind(id).first()) return json({error:'音效库正在写入，请稍后重试；有待审版本时请先取消提交'},409);
  return withUserStorageInvalidation(env, lib.owner_id, async () => {
    // 保留库行并标记 deleting：ID 不被复用，R2 清理失败时由定时 cleanupFailedLibraryWrites 重试。
    const marked=await markLibraryDeleting(env.DB,id,lib.owner_id);
    if(!marked.meta.changes) return json({error:'音效库正在写入，请稍后重试'},409);
    const completed=await finishLibraryDeletion(env,id,30);
    // Phase I1: audit trail (spec §83) — every successful delete is logged
    await logAdminAction(
      env,
      a.user,
      'library.delete',
      `library:${id}`,
      `「${(lib as any).library_name}」owner=${(lib as any).owner_id}${completed?'':'；后台继续清理'}`,
    );
    return json({ ok: true, pending:!completed },completed?200:202);
  });
}

// ── cover ────────────────────────────────────────────────────────────────────

/** POST /api/libraries/:id/cover — jpg/png 魔数校验，≤5MB，存 R2 community/<id>/cover.<ext> */
export async function apiCoverPost(request: Request, env: Env, seg: string) {
  const a = await requireWriter(request, env);
  if ('res' in a) return a.res;

  // 对应 multer 的错误优先级：超限/解析失败先于业务校验；multipart 头尾留 64KiB 余量。
  let form: FormData;
  try {
    const bytes = await readBoundedBody(request, COVER_MAX_BYTES + 64 * 1024, '封面超过 5MB');
    form = await new Response(bytes, { headers: { 'Content-Type': request.headers.get('Content-Type') ?? '' } }).formData();
  } catch (error) {
    if ((error as { status?: number }).status === 413) return json({ error: '封面超过 5MB' }, 413);
    return json({ error: '上传失败' }, 400);
  }
  const file = form.get('cover');
  const size = file instanceof File ? file.size : 0;
  if (size > COVER_MAX_BYTES) return json({ error: '封面超过 5MB' }, 413);

  const id = Number(seg);
  const lib = Number.isInteger(id) ? await getLibrary(env.DB, id) : null;
  if (!lib) return json({ error: '音效库不存在' }, 404);
  if ((lib as any).owner_id !== a.user.id && !isSuperAdmin(a.user)) {
    return json({ error: '只有库主或超级管理员可以设置封面' }, 403);
  }
  if (!(file instanceof File) || size === 0) {
    return json({ error: '未收到封面文件（字段名 cover）' }, 422);
  }

  const buf = new Uint8Array(await file.arrayBuffer());
  const isJpg = buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8;
  const isPng =
    buf.length > 4 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47;
  const extOk = /\.(jpe?g|png)$/i.test(file.name ?? '');
  if ((!isJpg && !isPng) || !extOk) {
    return json({ error: '封面只支持 jpg / png（内容与扩展名需一致）' }, 422);
  }
  const ext = isPng ? 'png' : 'jpg';
  try {
    // 新封面确认写入前必须保留旧封面；按本次写入的峰值空间预留，所有并发上传共用账本。
    const reservation = await reservePersistentWrite(env, { ...a.user, id: lib.owner_id }, size);
    const filename = `cover-${crypto.randomUUID()}.${ext}`, key = `community/${id}/${filename}`;
    let registered = false;
    try {
      const response = await withUserStorageInvalidation(env, lib.owner_id, async () => {
        await assertPersistentWrite(env, reservation);
        await beginCoverWrite(env.DB,id,lib.owner_id,lib.cover_image ?? null,filename);
        registered = true;
        await env.SOUNDS.put(key, buf, {
          httpMetadata: { contentType: ext === 'png' ? 'image/png' : 'image/jpeg' },
        });
        await assertPersistentWrite(env, reservation);
        await commitCoverWrite(env.DB,filename);
        await reapCoverWrite(env,filename).catch(e=>console.error('[cover] old cover cleanup deferred',e));
        return json({ ok: true, cover: `/api/libraries/${id}/cover` });
      });
      await finishPersistentWrite(env, reservation); return response;
    } catch (error) {
      if (registered) {
        try { await abandonCoverWrite(env.DB,filename); await reapCoverWrite(env,filename); }
        catch (cleanup) { console.error('[cover] publication cleanup deferred',cleanup); }
      }
      await rollbackPersistentWrite(env, reservation).catch(e => console.error('[cover] reservation cleanup deferred', e));
      throw error;
    }
  } catch (error) { return errorResponse(error, 'library.cover'); }
}

/** GET /api/libraries/:id/cover */
export async function apiCoverGet(request: Request, env: Env, seg: string) {
  const id = Number(seg);
  const lib = Number.isInteger(id) ? await getLibrary(env.DB, id) : null;
  const cover = (lib as any)?.cover_image;
  if (!lib || !cover || !COVER_RE.test(cover)) return json({ error: '无封面' }, 404);
  // 2026-10-08 安全自检 M4：私有 / 下架 / 待审库的封面只给库主或管理员
  if (!canSeeLibrary(env, lib, await sessionUser(request, env))) return json({ error: '无封面' }, 404);
  // 每次验证可见性后才可使用 ETag，避免封面在下架后继续命中旧缓存。
  const obj = await env.SOUNDS.get(`community/${id}/${cover}`, { onlyIf: request.headers });
  if (!obj) return json({ error: '无封面' }, 404);
  const headers = new Headers({
    'Content-Type': /\.png$/i.test(cover) ? 'image/png' : 'image/jpeg',
    'Cache-Control': 'private, no-cache, must-revalidate',
    ETag: obj.httpEtag,
  });
  if (!('body' in obj)) return new Response(null, { status: 304, headers });
  headers.set('Content-Length', String(obj.size));
  return new Response(obj.body, { status: 200, headers });
}

// ── 建库元数据校验（POST /api/libraries 本体在 uploads.ts）───────────────────

/**
 * Validate the provenance fields of a library-creation body.
 * → { ok: true, fields } / { ok: false, fields: { <field>: chineseError, … } }
 */
export function validateSourceFields(body: any) {
  const b = body ?? {};
  const sourceType = typeof b.sourceType === 'string' ? b.sourceType.trim() : '';
  const errors: Record<string, string> = {};
  if (sourceType !== 'original' && sourceType !== 'reupload' && sourceType !== 'derived') {
    errors.sourceType = '来源类型必填：original（原创）、reupload（转载）或 derived（素材加工）';
  }
  const originalCreator = typeof b.originalCreator === 'string' ? b.originalCreator.trim() : '';
  const sourceUrl = typeof b.sourceUrl === 'string' ? b.sourceUrl.trim() : '';
  const licenseInfo = typeof b.licenseInfo === 'string' ? b.licenseInfo.trim() : '';
  const idRaw = b.originalCreatorId;
  const originalCreatorId =
    typeof idRaw === 'number' && Number.isInteger(idRaw)
      ? idRaw
      : typeof idRaw === 'string' && /^\d+$/.test(idRaw.trim())
        ? Number(idRaw.trim())
        : null;

  if (sourceType === 'reupload' || sourceType === 'derived') {
    if (originalCreator.length < 1 || originalCreator.length > 60) {
      errors.originalCreator = '原作者名称必填（1–60 字）';
    }
    if ((sourceType === 'reupload' || idRaw != null && idRaw !== '') && (originalCreatorId === null || originalCreatorId <= 0)) {
      errors.originalCreatorId = '原作者 osu ID 必填（正整数）';
    }
    if (!HTTP_URL_RE.test(sourceUrl)) {
      errors.sourceUrl = '来源链接必填（http/https URL）';
    }
    if (licenseInfo.length < 1 || licenseInfo.length > 500) {
      errors.licenseInfo = '授权说明必填（1–500 字）';
    }
  }
  if (Object.keys(errors).length > 0) return { ok: false, fields: errors };
  // 非osu!作者的授权采样也能如实声明；继续沿用转载审核，不虚构账号或授予原创标记。
  const isReupload = sourceType === 'reupload' || sourceType === 'derived';
  return {
    ok: true,
    fields: {
      sourceType: isReupload ? 'reupload' : 'original',
      // original: creator is the owner implicitly — provenance fields nulled
      originalCreator: isReupload ? originalCreator : '',
      originalCreatorId: isReupload ? originalCreatorId : null,
      sourceUrl: isReupload ? sourceUrl : '',
      licenseInfo: isReupload ? licenseInfo : '',
      verificationStatus: isReupload ? 'pending' : 'verified',
    },
  };
}

// ── versions ─────────────────────────────────────────────────────────────────
// POST /api/libraries/:id/versions 已移至 uploads.ts（官方/社区两个分支共用那里的
// 上传清单读取与快照工具，避免 libraries ↔ uploads 循环依赖）。

/**
 * POST /api/libraries/:id/versions/:version/restore
 * 从已批准的不可变内容或旧快照生成新的独立提交，沿用相同的审核流程。
 * 旧批准版本在候审期间继续服务；公开指针与文件清单仅在审批事务中切换。
 */
export async function apiRestoreVersion(request: Request, env: Env, seg: string, ver: string) {
  const a=await requireWriter(request,env); if('res' in a) return a.res;
  const id=Number(seg); const lib=Number.isInteger(id)?await getLibrary(env.DB,id):null;
  if(!lib) return json({error:'音效库不存在'},404);
  if(lib.initializing) return json({error:'音效库仍在创建，请稍后重试'},409);
  try {
    if(lib.owner_id!==a.user.id && !isSuperAdmin(a.user)) throw fail(403,'只有库主可以恢复版本');
    if(lib.is_system) throw fail(422,'官方库不支持版本恢复');
    const v=typeof ver==='string'?ver.trim():'';
    if(!VERSION_RE.test(v)) throw fail(422,'版本号格式非法');
    const entries=await historicalRevisionFiles(env,lib,v);
    await captureLegacyVersion(env,lib);
    const indexes=lib.sound_storage==='sounds'?revisionIndexFiles(entries.map(e=>e.file)):[];
    const bytes=entries.reduce((n,e)=>n+e.file.size,0)+indexes.reduce((n,e)=>n+e.bytes.byteLength,0);
    const reservation=await reservePersistentWrite(env,{...a.user,id:lib.owner_id},bytes);
    try {
      const candidate=await withUserStorageInvalidation(env,lib.owner_id,async()=>stageLibraryRevision(env,lib,a.user,v,`恢复自 v${v}`,await needsContentReview(env,lib,a.user),
        async prefix=>{
          for(const e of entries) {
            await assertPersistentWrite(env,reservation);
            const obj=await env.SOUNDS.get(e.key);
            if(!obj || obj.size!==e.file.size || obj.etag!==e.etag) {
              await obj?.body.cancel();
              throw fail(422,'历史版本文件已变化，请重新加载');
            }
            await env.SOUNDS.put(prefix+e.file.path,obj.body,{httpMetadata:obj.httpMetadata});
          }
          for(const f of indexes) { await assertPersistentWrite(env,reservation); await env.SOUNDS.put(prefix+f.name,f.bytes,{httpMetadata:{contentType:'application/json'}}); }
          await assertPersistentWrite(env,reservation);
          return entries.map(e=>e.file);
        }));
      await finishPersistentWrite(env,reservation);
      return json({library:await getLibrary(env.DB,id),fileCount:entries.length,versions:await listVersions(env.DB,id),pending:candidate.pending,revisionId:candidate.revision.id});
    } catch(err) { await rollbackPersistentWrite(env,reservation).catch(e=>console.error('[restore] reservation rollback deferred',e)); throw err; }
  } catch(err) { return errorResponse(err,'restoreVersion'); }
}

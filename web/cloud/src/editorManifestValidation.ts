/** 云端保存及发送共用入口：只信账号内已登记的不可变对象，按引用次数计算展开成本。 */
import type { Env } from './env';
import { editorBlobObjectKey } from './editorBlobReservations';
import type { CloudSaveMeta } from '../../src/editor/cloud/cloudApi';
import { CLOUD_MAX_MANIFEST_BYTES, extractCloudSaveMeta, parseCloudJson, validateCloudManifest, validateCloudManifestForSave, validateCloudBudget } from '../../src/editor/cloud/cloudManifestPolicy';

const invalid = (message: string, status = 400) => Object.assign(new Error(message), { status });

/** 只返回本账号尚未进入回收流程的文件，查询沿用 D1 的分块绑定上限。 */
export async function registeredEditorBlobSizes(db: D1Database, userId: number, shas: string[]): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  for (let offset = 0; offset < shas.length; offset += 90) {
    const part = shas.slice(offset, offset + 90);
    const rows = await db.prepare(`SELECT sha256, size FROM editor_blobs b WHERE user_id = ? AND sha256 IN (${part.map(() => '?').join(',')})
      AND NOT EXISTS(SELECT 1 FROM editor_blob_deletions d WHERE d.user_id=b.user_id AND d.sha256=b.sha256)`)
      .bind(userId, ...part).all<{ sha256: string; size: number }>();
    for (const row of rows.results) out.set(row.sha256, row.size);
  }
  return out;
}

/** 读取账号内已登记的清单，先检查 R2 长度再解析。 */
export async function readStoredEditorManifest(env: Env, userId: number, manifestSha: string, size: number | undefined): Promise<unknown> {
  if (size === undefined) throw invalid('地图清单未上传完成，请重新保存');
  if (!Number.isSafeInteger(size) || size < 0) throw invalid('地图清单大小不合法');
  if (size > CLOUD_MAX_MANIFEST_BYTES) throw invalid('地图清单过大', 413);
  const object = await env.SOUNDS.get(await editorBlobObjectKey(env.DB, userId, manifestSha));
  if (!object) throw invalid('地图清单不存在，请重新保存');
  if (object.size > CLOUD_MAX_MANIFEST_BYTES) throw invalid('地图清单过大', 413);
  if (object.size !== size) throw invalid('地图清单大小与记录不符');
  const bytes = await object.arrayBuffer();
  if (bytes.byteLength !== size) throw invalid('地图清单大小与记录不符');
  try { return parseCloudJson(new TextDecoder().decode(bytes)); }
  catch (error) { throw invalid('地图清单格式不合法或超过安全加载限制', (error as { status?: number })?.status === 413 ? 413 : 400); }
}

/** 调用方持有账号锁；sizes 必须仅包含本版本列出的 SHA。 */
export async function validateStoredEditorManifest(env: Env, userId: number, manifestSha: string, sizes: ReadonlyMap<string, number>, purpose: 'save' | 'existing'): Promise<CloudSaveMeta> {
  const manifest = await readStoredEditorManifest(env, userId, manifestSha, sizes.get(manifestSha));
  try {
    if (purpose === 'save') validateCloudManifestForSave(manifest);
    else validateCloudManifest(manifest); // Existing saved versions may predate required asset checks.
    validateCloudBudget(manifest, manifestSha, sizes);
  } catch (error) {
    // 共享校验器只产生针对清单的用户可见错误；存储故障在上述范围外交给原有错误处理。
    throw invalid(error instanceof Error ? error.message : '地图清单不合法',
      (error as { status?: number })?.status === 413 ? 413 : 400);
  }
  return extractCloudSaveMeta(manifest);
}

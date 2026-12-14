import { parseSkinManifest, SKIN_MANIFEST_MAX, SKIN_SHA, type CloudSkinManifest, type CloudSkinSummary } from './skinCloudPolicy';
import type { ImportedSkin } from './types';
import { SKIN_LIMITS } from './types';

export async function skinSha(blob: Blob): Promise<string> {
  return [...new Uint8Array(await crypto.subtle.digest('SHA-256', await blob.arrayBuffer()))].map(v => v.toString(16).padStart(2, '0')).join('');
}
type Fetcher = (url: string, init?: RequestInit) => Promise<Response>;
export function createSkinCloudApi(accountId: number, assertCurrent: () => void, fetcher: Fetcher = fetch, signal?: AbortSignal) {
  const request = async (path: string, init?: RequestInit) => {
    assertCurrent();
    const headers = new Headers(init?.headers); headers.set('X-Skin-Account', String(accountId));
    const r = await fetcher('/api/editor/skins' + path, { ...init, headers, signal, cache: 'no-store' });
    assertCurrent();
    if (!r.ok) {
      const b = await r.json().catch(() => null) as { error?: string } | null;
      throw new Error(b?.error || `皮肤请求失败（${r.status}）`);
    }
    return r;
  };
  const json = async <T,>(path: string, init?: RequestInit): Promise<T> => {
    const value = await (await request(path, init)).json() as T;
    assertCurrent();
    return value;
  };
  const post = (body: unknown) => ({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  async function blob(sha: string, size: number): Promise<Blob> {
    if (!SKIN_SHA.test(sha) || size <= 0 || size > SKIN_LIMITS.maxFileBytes) throw new Error('云端皮肤文件信息无效');
    const response = await request('/blobs/' + sha);
    const reader = response.body?.getReader(); if (!reader) throw new Error('云端皮肤文件为空');
    const chunks: Uint8Array<ArrayBuffer>[] = []; let length = 0;
    try {
      while (true) {
        const part = await reader.read(); if (part.done) break;
        length += part.value.byteLength;
        if (length > size) { await reader.cancel(); throw new Error('云端皮肤文件超过登记大小'); }
        chunks.push(new Uint8Array(part.value)); assertCurrent();
      }
    } catch (error) {
      try { await reader.cancel(); } catch { /* Preserve the original read/identity error. */ }
      throw error;
    } finally { reader.releaseLock(); }
    const value = new Blob(chunks);
    if (value.size !== size || await skinSha(value) !== sha) throw new Error('云端皮肤文件校验失败，请重试');
    assertCurrent(); return value;
  }
  return {
    async list(): Promise<CloudSkinSummary[]> { return (await json<{ skins: CloudSkinSummary[] }>('')).skins; },
    async remove(id: string): Promise<void> { await json('/' + encodeURIComponent(id), { method: 'DELETE' }); },
    async upload(skin: ImportedSkin): Promise<CloudSkinSummary> {
      const uploads = new Map<string, Blob>();
      const assets: CloudSkinManifest['assets'] = [];
      for (const [path, value] of Object.entries(skin.files).sort(([a], [b]) => a.localeCompare(b))) {
        assertCurrent(); const sha256 = await skinSha(value); assertCurrent();
        assets.push({ path, sha256, size: value.size }); uploads.set(sha256, value);
      }
      const manifest: CloudSkinManifest = { format: 'hitsoundbox-skin', version: 1, name: skin.name, author: skin.author, config: skin.config, assets };
      const serialized = JSON.stringify(manifest); parseSkinManifest(serialized);
      const manifestBlob = new Blob([serialized], { type: 'application/json' }), manifestSha = await skinSha(manifestBlob);
      assertCurrent();
      uploads.set(manifestSha, manifestBlob);
      const blobs = [...uploads.keys()].sort();
      const { missing } = await json<{ missing: string[] }>('/blobs/check', post({ shas: blobs }));
      if (!Array.isArray(missing) || missing.some(sha => !uploads.has(sha))) throw new Error('云端皮肤上传响应无效');
      for (const sha of missing) await json('/blobs/' + sha, { method: 'PUT', headers: { 'Content-Type': 'application/octet-stream' }, body: uploads.get(sha) });
      return (await json<{ skin: CloudSkinSummary }>('', post({ id: manifestSha, manifest: manifestSha, blobs }))).skin;
    },
    async download(id: string): Promise<ImportedSkin> {
      const detail = await json<{ skin: CloudSkinSummary; manifest: string; blobs: string[] }>('/' + encodeURIComponent(id));
      if (!SKIN_SHA.test(detail.manifest)) throw new Error('云端皮肤清单标识无效');
      const response = await request('/blobs/' + detail.manifest);
      // Manifest reads have a small streaming limit, independent of response headers.
      const reader = response.body?.getReader(); if (!reader) throw new Error('云端皮肤清单为空');
      let length = 0; const parts: Uint8Array<ArrayBuffer>[] = [];
      try {
        while (true) { const p = await reader.read(); if (p.done) break; length += p.value.length; if (length > SKIN_MANIFEST_MAX) { await reader.cancel(); throw new Error('云端皮肤清单过大'); } parts.push(new Uint8Array(p.value)); assertCurrent(); }
      } catch (error) {
        try { await reader.cancel(); } catch { /* Preserve the original read/identity error. */ }
        throw error;
      } finally { reader.releaseLock(); }
      const manifestBlob = new Blob(parts);
      if (await skinSha(manifestBlob) !== detail.manifest) throw new Error('云端皮肤清单校验失败');
      assertCurrent();
      const m = parseSkinManifest(await manifestBlob.text());
      const expected = new Set([detail.manifest, ...m.assets.map(a => a.sha256)]);
      if (!Array.isArray(detail.blobs) || new Set(detail.blobs).size !== detail.blobs.length || expected.size !== detail.blobs.length || detail.blobs.some(sha => !expected.has(sha))) throw new Error('云端皮肤引用不完整');
      const files: Record<string, Blob> = Object.create(null), cache = new Map<string, Blob>();
      for (const a of m.assets) {
        const value = cache.get(a.sha256) ?? await blob(a.sha256, a.size); assertCurrent();
        if (value.size !== a.size) throw new Error('云端皮肤素材大小不一致');
        cache.set(a.sha256, value); files[a.path] = value;
      }
      assertCurrent();
      return { id: `cloud-${detail.manifest}`, name: m.name, author: m.author, config: m.config, files, importedAt: Date.now(), warnings: ['从云端保存到本机；仅应用支持的 osu!standard 静态物件与音效。'] };
    },
  };
}

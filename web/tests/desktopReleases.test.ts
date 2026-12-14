import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { safeNextPath } from '../cloud/src/auth';
import { EDGE_CACHE_PATHS } from '../cloud/src/edgeCache';
import {
  apiAdminDesktopLatest,
  apiDesktopDownloadLatest,
  apiDesktopDownloadVersion,
  apiDesktopLatest,
  apiDesktopFrontendOtaLatest,
  apiDesktopFrontendOtaDownload,
  apiDesktopUpdaterLatest,
  DESKTOP_LATEST_MANIFEST_KEY,
  parseDesktopReleaseManifest,
  type DesktopReleaseManifest,
} from '../cloud/src/desktopReleases';
import type { Env } from '../cloud/src/env';
import { json } from '../cloud/src/guards';

class MemoryR2 {
  private map = new Map<string, { bytes: Uint8Array; httpEtag: string; uploaded: Date }>();

  put(key: string, data: string | Uint8Array) {
    const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : data;
    this.map.set(key, {
      bytes,
      httpEtag: `"etag-${bytes.byteLength}"`,
      uploaded: new Date('2026-11-28T00:00:00Z'),
    });
  }

  async head(key: string) {
    const entry = this.map.get(key);
    if (!entry) return null;
    return {
      key,
      size: entry.bytes.byteLength,
      httpEtag: entry.httpEtag,
      uploaded: entry.uploaded,
    };
  }

  async get(key: string, opts?: { range?: { offset: number; length: number } }) {
    const entry = this.map.get(key);
    if (!entry) return null;
    const slice = opts?.range
      ? entry.bytes.slice(opts.range.offset, opts.range.offset + opts.range.length)
      : entry.bytes;
    return {
      key,
      size: entry.bytes.byteLength,
      httpEtag: entry.httpEtag,
      uploaded: entry.uploaded,
      body: new Blob([slice]).stream(),
      text: async () => new TextDecoder().decode(slice),
      arrayBuffer: async () => slice.buffer.slice(slice.byteOffset, slice.byteOffset + slice.byteLength),
    };
  }
}

function makeEnv(sounds: MemoryR2) {
  return {
    SOUNDS: sounds,
    EDGE_CACHE: 'off',
    DB: {
      prepare() {
        return {
          bind() {
            return {
              async first() {
                return null;
              },
              async all() {
                return { results: [] };
              },
              async run() {
                return { meta: { changes: 0 } };
              },
            };
          },
        };
      },
    } as unknown,
  } as unknown as Env;
}

class MemoryR2WithAuth extends MemoryR2 {
  sessions = new Map<string, { id: number; osu_id: number; username: string; role: string; status: string }>();
  constructor() {
    super();
    const hash = (t: string) => createHash('sha256').update(t).digest('hex');
    this.sessions.set(hash('admin-token'), {
      id: 1,
      osu_id: 3045895,
      username: 'AdminUser',
      role: 'admin',
      status: 'normal',
    });
    this.sessions.set(hash('user-token'), {
      id: 2,
      osu_id: 999999,
      username: 'NormalUser',
      role: 'user',
      status: 'normal',
    });
  }
}

function makeAuthEnv(r2: MemoryR2WithAuth): Env {
  return {
    SOUNDS: r2,
    EDGE_CACHE: 'off',
    ADMIN_OSU_IDS: '',
    DB: {
      prepare(sql: string) {
        let params: unknown[] = [];
        return {
          bind(...args: unknown[]) {
            params = args;
            return this;
          },
          async first() {
            if (sql.includes('FROM sessions')) {
              return r2.sessions.get(String(params[0])) ?? null;
            }
            return null;
          },
        };
      },
    } as unknown,
  } as unknown as Env;
}

const sampleManifest: DesktopReleaseManifest = {
  version: '1.0.0',
  notes: '首个正式版发布\n支持应用内自动检查更新',
  pubDate: '2026-11-28T00:00:00Z',
  minOs: 'Windows 10 / 11 (64-bit)',
  arch: 'x86_64',
  filename: 'HitsoundBox_1.0.0_x64-setup.exe',
  size: 16,
  sha256: 'a'.repeat(64),
  signature: 'dW50cnVzdGVkIGNvbW1lbnQ6IHNpZ25hdHVyZQ==',
  r2Key: 'releases/desktop/v1.0.0/HitsoundBox_1.0.0_x64-setup.exe',
};

describe('desktopReleases endpoints', () => {
  it('returns 404 for latest/download and 204 for updater when no release is published', async () => {
    const env = makeEnv(new MemoryR2());

    const latestRes = await apiDesktopLatest(env);
    expect(latestRes.status).toBe(404);

    const updaterRes = await apiDesktopUpdaterLatest(
      new Request('https://hitsoundbox.com/api/desktop/updater/latest.json'),
      env,
    );
    expect(updaterRes.status).toBe(204);

    const dlRes = await apiDesktopDownloadLatest(
      new Request('https://hitsoundbox.com/api/desktop/download'),
      env,
    );
    expect(dlRes.status).toBe(404);
  });

  it('serves public metadata, Tauri v2 updater JSON, 302 redirect, and binary installer', async () => {
    const r2 = new MemoryR2();
    const installerBytes = new TextEncoder().encode('MZ-FAKE-INSTALLER');
    const manifest: DesktopReleaseManifest = {
      ...sampleManifest,
      size: installerBytes.byteLength,
    };
    r2.put(DESKTOP_LATEST_MANIFEST_KEY, JSON.stringify(manifest));
    r2.put(manifest.r2Key, installerBytes);
    const env = makeEnv(r2);

    const latestRes = await apiDesktopLatest(env);
    expect(latestRes.status).toBe(200);
    const latestJson = (await latestRes.json()) as Record<string, unknown>;
    expect(latestJson.version).toBe('1.0.0');
    expect(latestJson.size).toBe(installerBytes.byteLength);
    expect(latestJson.downloadUrl).toBe('/api/desktop/download/v1.0.0/HitsoundBox_1.0.0_x64-setup.exe');
    expect(latestJson).not.toHaveProperty('r2Key');
    expect(latestJson).not.toHaveProperty('signature');

    const updaterRes = await apiDesktopUpdaterLatest(
      new Request('https://hitsoundbox.com/api/desktop/updater/latest.json'),
      env,
    );
    expect(updaterRes.status).toBe(200);
    const updaterJson = (await updaterRes.json()) as {
      version: string;
      pub_date: string;
      platforms: Record<string, { signature: string; url: string }>;
    };
    expect(updaterJson.version).toBe('1.0.0');
    expect(updaterJson.pub_date).toBe('2026-11-28T00:00:00Z');
    expect(updaterJson.platforms['windows-x86_64']).toEqual({
      signature: manifest.signature,
      url: 'https://hitsoundbox.com/api/desktop/download/v1.0.0/HitsoundBox_1.0.0_x64-setup.exe',
    });

    const redirectRes = await apiDesktopDownloadLatest(
      new Request('https://hitsoundbox.com/api/desktop/download'),
      env,
    );
    expect(redirectRes.status).toBe(302);
    expect(redirectRes.headers.get('Location')).toBe(
      'https://hitsoundbox.com/api/desktop/download/v1.0.0/HitsoundBox_1.0.0_x64-setup.exe',
    );

    const binRes = await apiDesktopDownloadVersion('1.0.0', 'HitsoundBox_1.0.0_x64-setup.exe', async (key, name) => {
      const obj = await r2.get(key);
      if (!obj) return json({ error: '安装包不存在' }, 404);
      return new Response(obj.body, {
        status: 200,
        headers: { 'Content-Disposition': `attachment; filename="${name}"` },
      });
    });
    expect(binRes.status).toBe(200);
    expect(binRes.headers.get('Content-Disposition')).toContain('HitsoundBox_1.0.0_x64-setup.exe');
    expect(await binRes.text()).toBe('MZ-FAKE-INSTALLER');
  });

  it('rejects invalid version or traversal filename and validates manifest schema', async () => {
    const noopServe = async () => json({ ok: true });
    const badFile = await apiDesktopDownloadVersion('1.0.0', '..%2Fsecret.exe', noopServe);
    expect(badFile.status).toBe(400);

    const badVer = await apiDesktopDownloadVersion('bad', 'HitsoundBox_1.0.0_x64-setup.exe', noopServe);
    expect(badVer.status).toBe(400);

    expect(parseDesktopReleaseManifest({ ...sampleManifest, r2Key: 'wrong/key.exe' })).toBeNull();
    expect(parseDesktopReleaseManifest(sampleManifest)).not.toBeNull();
  });

  it('allows /download in OAuth safeNextPath and edge-caches public release metadata only', () => {
    expect(safeNextPath('/download')).toBe('/download');
    expect(EDGE_CACHE_PATHS.some((re) => re.test('/api/desktop/latest'))).toBe(true);
    expect(EDGE_CACHE_PATHS.some((re) => re.test('/api/desktop/updater/latest.json'))).toBe(true);
    expect(EDGE_CACHE_PATHS.some((re) => re.test('/api/admin/desktop/latest'))).toBe(false);
    expect(EDGE_CACHE_PATHS.some((re) => re.test('/api/changelog'))).toBe(false);
    expect(EDGE_CACHE_PATHS.some((re) => re.test('/api/desktop/download/v1.0.0/HitsoundBox_1.0.0_x64-setup.exe'))).toBe(
      false,
    );
  });

  it('hides admin-backend release notes from public endpoints and exposes them only on /api/admin/desktop/latest', async () => {
    const r2 = new MemoryR2WithAuth();
    const manifest: DesktopReleaseManifest = {
      ...sampleManifest,
      version: '1.0.1',
      filename: 'HitsoundBox_1.0.1_x64-setup.exe',
      r2Key: 'releases/desktop/v1.0.1/HitsoundBox_1.0.1_x64-setup.exe',
      notes: '新增管理后台「更新日志」管理页，支持在线新增、编辑、删除与恢复更新日志条目\n优化更新日志页与云端数据的同步机制，支持实时应用管理后台的修改',
    };
    r2.put(DESKTOP_LATEST_MANIFEST_KEY, JSON.stringify(manifest));
    const env = makeAuthEnv(r2);

    const pubLatest = (await (await apiDesktopLatest(env)).json()) as Record<string, unknown>;
    expect(pubLatest.notes).toBe('优化并修复了部分使用体验。');
    expect(pubLatest).not.toHaveProperty('adminNotes');

    const pubUpdater = (await (
      await apiDesktopUpdaterLatest(new Request('https://hitsoundbox.com/api/desktop/updater/latest.json'), env)
    ).json()) as { notes: string };
    expect(pubUpdater.notes).toBe('优化并修复了部分使用体验。');

    const unauthAdmin = await apiAdminDesktopLatest(
      new Request('https://hitsoundbox.com/api/admin/desktop/latest'),
      env,
    );
    expect(unauthAdmin.status).toBe(401);

    const userAdmin = await apiAdminDesktopLatest(
      new Request('https://hitsoundbox.com/api/admin/desktop/latest', {
        headers: { Cookie: 'osl_session=user-token' },
      }),
      env,
    );
    expect(userAdmin.status).toBe(403);

    const adminRes = await apiAdminDesktopLatest(
      new Request('https://hitsoundbox.com/api/admin/desktop/latest', {
        headers: { Cookie: 'osl_session=admin-token' },
      }),
      env,
    );
    expect(adminRes.status).toBe(200);
    expect(adminRes.headers.get('Cache-Control')).toBe('private, no-store');
    const adminJson = (await adminRes.json()) as { notes: string; adminNotes: string; hasPublicNotes: boolean };
    expect(adminJson.notes).toBe('优化并修复了部分使用体验。');
    expect(adminJson.adminNotes).toContain('新增管理后台「更新日志」管理页');
    expect(adminJson.hasPublicNotes).toBe(false);
  });
});

describe('desktop frontend OTA', () => {
  const filename = 'HitsoundBox-frontend_a.zip';
  const key = 'releases/desktop/frontend/latest.json';
  const request = new Request('https://example.test/api/desktop/frontend/latest.json');
  const manifest = {
    bundleVersion: 'a+2', minShellVersion: '1.1.0', pubDate: sampleManifest.pubDate,
    notes: 'Public\n管理后台工具', adminNotes: 'internal', signature: 'sig', size: 10,
    sha256: 'a'.repeat(64), filename, r2Key: 'releases/desktop/frontend/va+2/' + filename,
  };

  it('projects public fields only and allows edge caching of the manifest', async () => {
    const bucket = new MemoryR2();
    bucket.put(key, JSON.stringify(manifest));
    const response = await apiDesktopFrontendOtaLatest(request, makeEnv(bucket));
    const publicManifest = { bundleVersion: manifest.bundleVersion, minShellVersion: manifest.minShellVersion,
      pubDate: manifest.pubDate, signature: manifest.signature, size: manifest.size, sha256: manifest.sha256, filename: manifest.filename };
    expect(await response.json()).toEqual({ ...publicManifest, notes: 'Public',
      url: 'https://example.test/api/desktop/frontend/download/va+2/' + filename });
    expect(response.headers.get('cache-control')).toBe('public, max-age=60, s-maxage=60');
    expect(EDGE_CACHE_PATHS.some(re => re.test(new URL(request.url).pathname))).toBe(true);
  });

  it('returns an uncached 204 for absent, malformed or inconsistent manifests', async () => {
    for (const raw of [null, '{', ...[{ r2Key: 'wrong' }, { size: 1.5 }, { size: 67108865 },
      { sha256: 'A'.repeat(64) }, { notes: null }, { minShellVersion: '1' }, { signature: ' ' },
      { bundleVersion: 'a..b' }, { filename: 'HitsoundBox-frontend_...zip' },
      { minShellVersion: '01.0.0' }, { minShellVersion: '1.1.0-rc..1' },
      { builtForShellVersion: '1.01.0' }, { builtForShellVersion: null }, { builtForShellVersion: 1 },
      { builtForShellVersion: '1.2' }, { builtForShellVersion: '1.2.0+' },
    ].map(patch => JSON.stringify({ ...manifest, ...patch }))]) {
      const bucket = new MemoryR2();
      if (raw !== null) bucket.put(key, raw);
      const res = await apiDesktopFrontendOtaLatest(request, makeEnv(bucket));
      expect([res.status, res.headers.get('cache-control'), await res.text()]).toEqual([204, 'no-store', '']);
    }
  });

  it('publishes the optional shell target including prerelease and build identifiers', async () => {
    const bucket = new MemoryR2();
    const versions = { minShellVersion: '0.1.0-rc.1+build.7', builtForShellVersion: '1.2.0+win.2' };
    bucket.put(key, JSON.stringify({ ...manifest, ...versions }));
    const response = await apiDesktopFrontendOtaLatest(request, makeEnv(bucket));
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject(versions);
  });

  it('validates decoded path segments before serving a versioned R2 key', async () => {
    const serve = async (key: string, name: string) => new Response(key + ' ' + name);
    expect(await (await apiDesktopFrontendOtaDownload('a%2B2', filename, serve)).text()).toBe(manifest.r2Key + ' ' + filename);
    for (const [v, file] of [['a..b', filename], ['%', filename], ['a', '..%2f' + filename]]) {
      expect((await apiDesktopFrontendOtaDownload(v, file, serve)).status).toBe(400);
    }
  });
});

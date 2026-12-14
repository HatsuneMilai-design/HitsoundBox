import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { describe, expect, it, vi } from 'vitest';

describe('开发种子仅可访问本机 Worker', () => {
  it.each(['https://osu-sound-library.ppysb.workers.dev', 'http://localhost.example.com', 'http://127.0.0.1.example.com', 'https://localhost', 'http://user:pass@localhost', 'http://localhost/other', 'http://localhost?x=1'])('拒绝非本机原点 %s', async (base) => {
    const { localWorkerBase } = await import('../scripts/localWorker.mjs');
    expect(() => localWorkerBase(base)).toThrow('仅允许');
  });

  it.each(['http://localhost:8787', 'http://127.0.0.1:8787', 'http://[::1]:8787'])('允许 HTTP loopback %s', async (base) => {
    const { localWorkerBase } = await import('../scripts/localWorker.mjs');
    expect(localWorkerBase(base)).toBe(base);
  });

  it('本机 fetch 禁止重定向，保留 POST 与 Cookie', async () => {
    const { fetchLocalWorker } = await import('../scripts/localWorker.mjs');
    const response = new Response('{}');
    const fake = vi.fn().mockResolvedValue(response);
    expect(await fetchLocalWorker('http://127.0.0.1:8787', '/api/admin/reindex', {
      method: 'POST', headers: { Cookie: 'local-cookie' }, redirect: 'follow',
    }, fake)).toBe(response);
    expect(fake).toHaveBeenCalledWith('http://127.0.0.1:8787/api/admin/reindex', {
      method: 'POST', headers: { Cookie: 'local-cookie' }, redirect: 'error',
    });
  });

  it('仅本机假登录手动读取 302，不能跟随外部目标', async () => {
    const { fetchLocalWorker } = await import('../scripts/localWorker.mjs');
    const fake = vi.fn().mockResolvedValue(new Response(null, { status: 302 }));
    await fetchLocalWorker('http://127.0.0.1:8787', '/api/auth/mock', { redirect: 'manual' }, fake);
    expect(fake.mock.calls[0][1].redirect).toBe('manual');
    expect(() => fetchLocalWorker('http://127.0.0.1:8787', '//production.example/api/admin/reindex', {}, fake)).toThrow('仅允许');
    expect(fake).toHaveBeenCalledTimes(1);
  });

  it('实际 seed 命令在任何网络访问前拒绝公网 BASE', () => {
    const temp = mkdtempSync(path.join(os.tmpdir(), 'osl-seed-isolation-'));
    try {
      const preload = path.join(temp, 'block-network.mjs');
      writeFileSync(preload, "globalThis.fetch = async () => { console.error('__FETCH_CALLED__'); throw new Error('blocked'); };\n");
      const result = spawnSync(process.execPath, ['--import', pathToFileURL(preload).href,
        path.resolve(__dirname, '../scripts/dev-seed.mjs'), '--base',
        'https://osu-sound-library.ppysb.workers.dev'], { encoding: 'utf8' });
      expect(result.status).toBe(1);
      expect(result.stderr).toContain('仅允许');
      expect(result.stderr).not.toContain('__FETCH_CALLED__');
    } finally {
      rmSync(temp, { recursive: true, force: true });
    }
  });
});

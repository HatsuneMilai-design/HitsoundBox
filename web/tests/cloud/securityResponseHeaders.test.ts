import { afterEach, describe, expect, it, vi } from 'vitest';
import { SECURITY_HEADERS } from '../../cloud/src/securityHeaders';

vi.mock('../../cloud/src/archiveReader', () => ({ openArchive: vi.fn() }));
import worker from '../../cloud/src/worker';

const ctx = { waitUntil() {} } as unknown as Parameters<typeof worker.fetch>[2];
const envWithAssets = (fetch: (request: Request) => Promise<Response>) => ({
  RATE_LIMITS: 'off', ASSETS: { fetch },
}) as unknown as Parameters<typeof worker.fetch>[1];

function expectSecurityHeaders(response: Response) {
  for (const [name, value] of Object.entries(SECURITY_HEADERS)) expect(response.headers.get(name), name).toBe(value);
  expect(response.headers.get('Strict-Transport-Security')).toBe('max-age=2592000');
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('Worker 全部响应路径的 HTTPS 安全头', () => {
  it('普通响应保留状态和正文，并附上完整安全头', async () => {
    const response = await worker.fetch(new Request('https://example.test/editor'), envWithAssets(async () => new Response('editor')), ctx);
    expect(response.status).toBe(200);
    expect(await response.text()).toBe('editor');
    expectSecurityHeaders(response);
  });

  it('本地 HTTP 仍可直接开发，不由 Worker 强制跳到 HTTPS', async () => {
    const response = await worker.fetch(new Request('http://127.0.0.1:8791/editor'), envWithAssets(async () => new Response('local')), ctx);
    expect(response.status).toBe(200);
    expect(response.headers.has('Location')).toBe(false);
    expect(await response.text()).toBe('local');
  });

  it('发布前留下的旧边缘缓存响应也即时补齐安全头', async () => {
    const fetchAssets = vi.fn();
    vi.stubGlobal('caches', { default: { match: async () => new Response('cached', { headers: { 'Cache-Control': 'public, max-age=300' } }) } });
    const response = await worker.fetch(new Request('https://example.test/api/settings'), envWithAssets(fetchAssets), ctx);
    expect(response.headers.get('X-Edge-Cache')).toBe('HIT');
    expect(response.headers.get('Cache-Control')).toBe('public, max-age=300');
    expect(await response.text()).toBe('cached');
    expectSecurityHeaders(response);
    expect(fetchAssets).not.toHaveBeenCalled();
  });

  it('缓存保留原有更严格的 CSP sandbox', async () => {
    const sandbox = "sandbox; default-src 'none'";
    vi.stubGlobal('caches', { default: { match: async () => new Response('data', { headers: { 'Content-Security-Policy': sandbox } }) } });
    const response = await worker.fetch(new Request('https://example.test/api/settings'), envWithAssets(vi.fn()), ctx);
    expect(response.headers.get('Strict-Transport-Security')).toBe('max-age=2592000');
    expect(response.headers.get('Content-Security-Policy')).toBe(sandbox);
  });

  it('新响应保留原有 CSP sandbox 与下载头', async () => {
    const sandbox = "sandbox; default-src 'none'";
    const response = await worker.fetch(new Request('https://example.test/test-download'), envWithAssets(async () => new Response('data', {
      headers: { 'Content-Security-Policy': sandbox, 'Content-Disposition': 'attachment', 'Cache-Control': 'private, no-store' },
    })), ctx);
    expect(response.headers.get('Strict-Transport-Security')).toBe('max-age=2592000');
    expect(response.headers.get('Content-Security-Policy')).toBe(sandbox);
    expect(response.headers.get('Content-Disposition')).toBe('attachment');
    expect(response.headers.get('Cache-Control')).toBe('private, no-store');
  });

  it('内部错误响应也附上安全头，且继续隐藏错误细节', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const response = await worker.fetch(new Request('https://example.test/editor'), envWithAssets(async () => { throw new Error('private-internal-detail'); }), ctx);
    expect(response.status).toBe(500);
    expect(await response.text()).not.toContain('private-internal-detail');
    expectSecurityHeaders(response);
  });
});

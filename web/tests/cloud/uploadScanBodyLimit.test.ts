import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createSession } from '../../cloud/src/db';
import { securityDbFixture } from './securityDbFixture';

vi.mock('../../cloud/src/archiveReader', () => ({ openArchive: vi.fn() }));
vi.mock('../../cloud/src/quota', async original => ({
  ...await original<typeof import('../../cloud/src/quota')>(),
  storageQuotaExceeded: async () => null,
}));
import { apiUploadScan, DIRECT_UPLOAD_MAX } from '../../cloud/src/uploads';

let f: ReturnType<typeof securityDbFixture>;
let token: string;
beforeEach(async () => {
  f = securityDbFixture();
  f.sqlite.exec("INSERT INTO users(id,osu_id,username,status) VALUES(1,101,'uploader','normal');");
  token = await createSession(f.db, 1);
});
afterEach(() => f.sqlite.close());

describe('直接上传扫描的请求体边界', () => {
  it('没有 Content-Length 的超限 multipart 在 formData 前按真实字节返回 413', async () => {
    const chunk = new Uint8Array(1024 * 1024);
    let pulls = 0, cancelled = false;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) { pulls++; controller.enqueue(chunk); },
      cancel() { cancelled = true; },
    });
    const request = new Request('https://example.test/api/uploads/scan', {
      method: 'POST',
      headers: { Cookie: `osl_session=${token}`, 'Content-Type': 'multipart/form-data; boundary=x' },
      body: stream, duplex: 'half',
    } as RequestInit & { duplex: string });
    const response = await apiUploadScan(request, f.env);
    expect(response.status).toBe(413);
    expect(cancelled).toBe(true);
    expect(pulls).toBeLessThanOrEqual(Math.ceil((DIRECT_UPLOAD_MAX + 64 * 1024) / chunk.byteLength) + 2);
  });

  it('未超限但不是合法 multipart 时保持原来的 400', async () => {
    const request = new Request('https://example.test/api/uploads/scan', {
      method: 'POST',
      headers: { Cookie: `osl_session=${token}`, 'Content-Type': 'multipart/form-data; boundary=x' },
      body: 'not a multipart body',
    });
    const response = await apiUploadScan(request, f.env);
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ reasons: ['上传失败'] });
  });
});

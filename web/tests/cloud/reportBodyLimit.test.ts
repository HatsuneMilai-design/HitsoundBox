import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createSession } from '../../cloud/src/db';

vi.mock('../../cloud/src/archiveReader', () => ({ openArchive: vi.fn() }));
import { apiReportCreate } from '../../cloud/src/adminOps';
import { securityDbFixture } from './securityDbFixture';

let f: ReturnType<typeof securityDbFixture>;
let token: string;
beforeEach(async () => {
  f = securityDbFixture();
  f.sqlite.exec(`INSERT INTO users(id,osu_id,username,status) VALUES(1,101,'reporter','normal'),(2,102,'owner','normal');
    INSERT INTO libraries(id,owner_id,library_name,visibility,verification_status,is_system)
      VALUES(1,2,'target','public','verified',0);`);
  token = await createSession(f.db, 1);
});
afterEach(() => f.sqlite.close());

describe('用户举报 JSON 正文边界', () => {
  it('正文超过 64KiB 返回明确 413，不写入举报', async () => {
    const raw = JSON.stringify({ targetType: 'library', targetId: '1', kind: 'spam', description: 'x'.repeat(64 * 1024) });
    const bytes = new TextEncoder().encode(raw);
    let sent = false;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) { if (!sent) { sent = true; controller.enqueue(bytes); controller.close(); } },
    });
    const request = new Request('https://example.test/api/reports', {
      method: 'POST', headers: { Cookie: `osl_session=${token}`, 'Content-Type': 'application/json' },
      body: stream, duplex: 'half',
    } as RequestInit & { duplex: string });
    const response = await apiReportCreate(request, f.env);
    expect(response.status).toBe(413);
    expect(f.sqlite.prepare('SELECT COUNT(*) AS n FROM reports').get()).toEqual({ n: 0 });
  });
});

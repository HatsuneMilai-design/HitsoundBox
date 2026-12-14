import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createSession, insertBoard } from '../../cloud/src/db';
import { apiBoardCreate, apiBoardsMine, apiBoardDelete, validateBoardMapping } from '../../cloud/src/social';
import { securityDbFixture } from './securityDbFixture';

let f: ReturnType<typeof securityDbFixture>;
let token: string;
beforeEach(async () => {
  f = securityDbFixture();
  f.sqlite.exec("INSERT INTO users(id,osu_id,username) VALUES(1,101,'board-owner')");
  token = await createSession(f.db, 1);
});
afterEach(() => f.sqlite.close());
const stored = () => f.sqlite.prepare('SELECT mapping FROM sound_boards').all();
const request = (raw: string) => new Request('https://example.test/api/boards', {
  method: 'POST', headers: { Cookie: `osl_session=${token}`, 'Content-Type': 'application/json' }, body: raw,
});

describe('试听板只持久化白名单映射，并限制保留内容与完整请求的字节数', () => {
  it('直接调用保存层也剔除额外字段，并在写入前拒绝非法映射', async () => {
    await insertBoard(f.db, 1, '直接保存', { a: { source: 'official', path: 'a.wav', extra: 'discard' } });
    expect(JSON.parse(String(stored()[0].mapping))).toEqual({ a: { source: 'official', path: 'a.wav' } });
    await expect(insertBoard(f.db, 1, '非法板', { a: { source: 'invalid', path: 'a.wav' } })).rejects.toMatchObject({ status: 422 });
    expect(stored()).toHaveLength(1);
  });

  it('额外字段自动剔除，path-only、url-only 和两者同时存在的正常映射原样保存及读回', async () => {
    const mapping = {
      don: { source: 'official', path: 'Cursor/cursor-click.wav', metadata: { arbitrary: 'discard' } },
      kat: { source: 'community', url: '/community/2/声.wav', extension: 'discard' },
      combo: { source: 'community', path: 'combo.wav', url: '/community/2/combo.wav' },
    };
    const expected = {
      don: { source: 'official', path: 'Cursor/cursor-click.wav' },
      kat: { source: 'community', url: '/community/2/声.wav' },
      combo: { source: 'community', path: 'combo.wav', url: '/community/2/combo.wav' },
    };
    const response = await apiBoardCreate(request(JSON.stringify({ name: '正常板', mapping, extra: ['discard'] })), f.env);
    expect(response.status).toBe(200);
    expect((await response.json()).board.mapping).toEqual(expected);
    expect(JSON.parse(String(stored()[0].mapping))).toEqual(expected);
    const mine = await apiBoardsMine(new Request('https://example.test/api/boards/mine', { headers: { Cookie: `osl_session=${token}` } }), f.env);
    expect((await mine.json()).boards[0].mapping).toEqual(expected);
  });

  it('保留字段总大小按 UTF-8 字节计算，单字段字符上限内也不能无界扩张', async () => {
    const mapping = Object.fromEntries(Array.from({ length: 32 }, (_, i) => [
      `slot-${String.fromCharCode(97 + Math.floor(i / 26))}${String.fromCharCode(97 + i % 26)}`,
      { source: 'community', path: '音'.repeat(500), url: '音'.repeat(500) },
    ]));
    expect(validateBoardMapping(mapping)).toBeTruthy();
    expect((await apiBoardCreate(request(JSON.stringify({ name: '超字节板', mapping })), f.env)).status).toBe(422);
    expect(stored()).toEqual([]);
  });

  it('超长键名与数组值拒绝，合法非 ASCII 路径照常保留', async () => {
    expect(validateBoardMapping({ ['a'.repeat(65)]: { source: 'official', path: 'a.wav' } })).toBeTruthy();
    expect(validateBoardMapping({ a: Object.assign([], { source: 'official', path: 'a.wav' }) })).toBeTruthy();
    expect(validateBoardMapping({ a: { source: 'official', path: '中文/音.wav' } })).toBeNull();
  });

  it.each([undefined, '1'])('无 Content-Length 或谎报小长度，超限完整请求在 JSON 解析前被拒绝（%s）', async (length) => {
    const raw = JSON.stringify({ name: '超正文板', mapping: {}, discarded: 'x'.repeat(128 * 1024) });
    const cancel = vi.fn();
    const bytes = new TextEncoder().encode(raw);
    let sent = false;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) { if (!sent) { sent = true; controller.enqueue(bytes); } }, cancel,
    });
    const req = new Request('https://example.test/api/boards', {
      method: 'POST', headers: { Cookie: `osl_session=${token}`, ...(length ? { 'Content-Length': length } : {}) },
      body: stream, duplex: 'half',
    } as RequestInit & { duplex: string });
    expect((await apiBoardCreate(req, f.env)).status).toBe(413);
    expect(stored()).toEqual([]);
    expect(cancel).toHaveBeenCalledOnce();
  });

  it('声明超限正文不读取请求流，未登录仍先返回 401', async () => {
    const req = request('{"name":"a","mapping":{}}');
    req.headers.set('Content-Length', String(128 * 1024 + 1));
    expect((await apiBoardCreate(req, f.env)).status).toBe(413);
    expect(req.bodyUsed).toBe(false);
    const anon = new Request(req, { headers: { 'Content-Length': String(128 * 1024 + 1) } });
    expect((await apiBoardCreate(anon, f.env)).status).toBe(401);
    expect(stored()).toEqual([]);
  });

  it('暂停账号不能删除自己的试听板，记录保持不变', async () => {
    const board = await insertBoard(f.db, 1, '暂停前创建', {});
    f.sqlite.exec("UPDATE users SET status='suspended' WHERE id=1");
    const response = await apiBoardDelete(new Request(`https://example.test/api/boards/${board.id}`, {
      method: 'DELETE', headers: { Cookie: `osl_session=${token}` },
    }), f.env, String(board.id));
    expect(response.status).toBe(403);
    expect(f.sqlite.prepare('SELECT COUNT(*) AS n FROM sound_boards').get()).toEqual({ n: 1 });
  });
});

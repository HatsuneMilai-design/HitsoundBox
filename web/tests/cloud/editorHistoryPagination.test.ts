import { afterEach, describe, expect, it, vi } from 'vitest';
import { quotaFixture } from './quotaFixture';
const auth = vi.hoisted(() => ({ user: { id: 1, role: 'user' } }));
vi.mock('../../cloud/src/guards', async original => ({ ...await original<typeof import('../../cloud/src/guards')>(), requireAuth: async () => ({ user: auth.user }) }));
import { apiEditorSavesList, ensureEditorSchema } from '../../cloud/src/editorSaves';
const fixtures: ReturnType<typeof quotaFixture>[] = [];
afterEach(() => { fixtures.splice(0).forEach(f => f.sqlite.close()); auth.user.id = 1; });
async function seed() {
  const f = quotaFixture(); fixtures.push(f); await ensureEditorSchema(f.db);
  const insert = f.sqlite.prepare('INSERT INTO editor_saves(id,user_id,file_key,name,manifest,blobs,size,created_at) VALUES(?,?,?,?,?,?,?,?)');
  // 31个文件，各20版；时间刻意全部相同，验证同毫秒分页的稳定性。
  for (let file = 0; file < 31; file++) for (let version = 0; version < 20; version++) insert.run(`${file}-${version}`, 1, `p_${file}`, `文件 ${file}`, 'a'.repeat(64), '[]', 1, 1000);
  insert.run('private-other', 2, 'other', '不可见', 'a'.repeat(64), '[]', 1, 9999);
  return f;
}
const list = (f: Awaited<ReturnType<typeof seed>>, query = '') => apiEditorSavesList(new Request(`https://local.test/api/editor/saves${query}`), f.env);

describe('云端文件与历史分页', () => {
  it('全局旧客户端列表提供稳定游标，620版可完整读出且不混入其他账号', async () => {
    const f = await seed(); let cursor: string | null = null; const ids: string[] = [];
    do {
      const body = await (await list(f, cursor ? `?cursor=${encodeURIComponent(cursor)}` : '')).json();
      ids.push(...body.saves.map((s: { id: string }) => s.id)); cursor = body.nextCursor;
    } while (cursor);
    expect(ids).toHaveLength(620); expect(new Set(ids).size).toBe(620); expect(ids).not.toContain('private-other');
  });
  it('文件页每个文件只列最新一版、附带版本数，分页后没有遗漏', async () => {
    const f = await seed(); const first = await (await list(f, '?files=1&currentFileKey=p_0')).json();
    expect(first.saves).toHaveLength(25); expect(first.currentFile.fileKey).toBe('p_0');
    expect(first.saves.every((s: { id: string; versionCount: number }) => s.id.endsWith('-19') && s.versionCount === 20)).toBe(true);
    const second = await (await list(f, `?files=1&cursor=${encodeURIComponent(first.nextCursor)}`)).json();
    expect(second.saves).toHaveLength(6); expect(second.nextCursor).toBeNull();
    expect(new Set([...first.saves, ...second.saves].map(s => s.fileKey)).size).toBe(31);
  });
  it('单文件历史单独分页，不能串文件或账号', async () => {
    const f = await seed(); const first = await (await list(f, '?fileKey=p_0')).json();
    expect(first.saves).toHaveLength(10); expect(first.saves.every((s: { fileKey: string }) => s.fileKey === 'p_0')).toBe(true);
    const second = await (await list(f, `?fileKey=p_0&cursor=${encodeURIComponent(first.nextCursor)}`)).json();
    expect(second.saves).toHaveLength(10); expect(second.nextCursor).toBeNull();
    auth.user.id = 2;
    expect((await (await list(f, '?fileKey=p_0&currentFileKey=p_0')).json()).saves).toEqual([]);
    expect((await (await list(f, '?files=1&currentFileKey=p_0')).json()).currentFile).toBeNull();
  });
  it.each(['?cursor=bad', '?cursor=1000:0', '?fileKey=../other', '?currentFileKey=../other', '?files=1&fileKey=p_0'])('非法分页参数拒绝：%s', async query => {
    const f = await seed(); expect((await list(f, query)).status).toBe(400);
  });
});

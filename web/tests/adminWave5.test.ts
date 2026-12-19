import { readFileSync } from 'node:fs';
import { afterEach, expect, it, vi } from 'vitest';
import { pathForRoute, routeFromPath } from '@/lib/route';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

const hooks = vi.hoisted(() => ({
  effects: [] as Array<() => (() => void) | void>,
  writes: [] as unknown[],
}));
vi.mock('react', async original => ({
  ...await original<typeof import('react')>(),
  useEffect: (effect: () => void) => hooks.effects.push(effect),
  useState: (value: unknown) => [value, (next: unknown) => hooks.writes.push(next)],
  useRef: (current: unknown) => ({ current }),
  useCallback: (fn: unknown) => fn,
}));
afterEach(() => { hooks.effects.length = hooks.writes.length = 0; vi.useRealTimers(); });
const read = (path: string) => readFileSync('src/' + path, 'utf8');
const page = read('pages/AdminPage.tsx');
const files = read('components/admin/AdminFiles.tsx');

it('keeps the operations route superadmin-only and waits for identity before denial', () => {
  expect(pathForRoute(routeFromPath('/admin/operations'))).toBe('/admin/operations');
  expect(page).toContain("tab === 'operations' && (user?.role === 'superadmin'");
  expect(page).toContain('!meChecked && !isAdmin');
});

it.each([
  ['pages/AdminPage.tsx', 3],
  ['components/admin/AdminLibraries.tsx', 1],
  ['components/admin/AdminModeration.tsx', 3],
] as const)('routes every live refresh through the same query as initial load in %s', (path, count) => {
  const source = read(path);
  expect(source.match(/useAdminQuery\(/g)).toHaveLength(count);
  expect(source.match(/, refresh\)|onRefresh: refresh/g)).toHaveLength(count);
  expect(source).not.toMatch(/void fetch(?:Review|Admin).*\.then/);
});

it('drops late websocket data and stale errors after a new query or unmount', async () => {
  vi.useFakeTimers();
  const { useAdminQuery } = await import('@shared/lib/useAdminQuery');
  const slow = deferred<string>();
  const later = deferred<string>();
  const query = vi.fn().mockResolvedValueOnce('initial').mockReturnValueOnce(slow.promise)
    .mockResolvedValueOnce('current').mockReturnValueOnce(later.promise);
  const { refresh, load } = useAdminQuery(query, 250);
  const cleanups = hooks.effects.map(fn => fn());
  await vi.advanceTimersByTimeAsync(250);
  const stale = refresh();
  await load();
  slow.resolve('stale');
  await stale;
  expect(hooks.writes).toContain('initial');
  expect(hooks.writes).toContain('current');
  expect(hooks.writes).not.toContain('stale');
  const pending = refresh();
  cleanups.forEach(fn => fn?.());
  const count = hooks.writes.length;
  later.reject(new Error('stale'));
  await pending;
  await load();
  expect(hooks.writes).toHaveLength(count);
});

it('limits official mutations to superadmin overlays and encodes audition paths by library', async () => {
  const { adminFilePolicy } = await import('@shared/lib/adminFiles');
  const row = { is_system: 1, library_id: 2, path: '__extra__/a #.wav' };
  expect(adminFilePolicy(row, false)).toMatchObject({ writable: false, url: '/sounds-extra/a%20%23.wav' });
  expect(adminFilePolicy(row, true)).toMatchObject({ writable: true, overlay: true });
  expect(adminFilePolicy({ ...row, path: 'a.wav' }, true).writable).toBe(false);
  expect(adminFilePolicy({ ...row, is_system: 0 }, false)).toMatchObject({
    writable: true, overlay: false, url: '/community/2/__extra__/a%20%23.wav',
  });
  for (const path of ['../evil.wav', 'text.txt', '/other.wav', 'a//b.ogg']) {
    expect(adminFilePolicy({ ...row, path }, true).url).toBeNull();
  }
  expect(files).toContain('auditionLibrarySound(');
  expect(files).toContain('stopLibraryAudition');
  expect(files).toContain('type="button"');
});

it('locks file actions synchronously before dialogs and releases on rejection', async () => {
  const { useAdminFileAction } = await import('@shared/lib/adminFiles');
  const { run } = useAdminFileAction();
  const pending = deferred<void>();
  const work = vi.fn(() => pending.promise);
  const first = run(work);
  await run(work);
  expect(work).toHaveBeenCalledOnce();
  pending.reject(new Error('offline'));
  await expect(first).rejects.toThrow('offline');
  const retry = vi.fn(async () => {});
  await run(retry);
  expect(retry).toHaveBeenCalledOnce();
  expect(files).toContain('disabled={busy}');
  expect(files).toContain('run(');
});

it('documents volume shortcuts, structural undo and admin file permissions', () => {
  const help = read('components/HelpButton.tsx');
  expect(help).toContain('Alt + 滚轮');
  expect(help).not.toContain('顶栏音量条');
  expect(help).toContain('结构撤销');
  expect(help).toContain('仅超级管理员可修改官方覆盖文件');
});

it('describes pending and guest beatmaps on both profile pages', () => {
  const help = read('components/HelpButton.tsx');
  expect(help.match(/Pending、客串谱面/g)).toHaveLength(2);
});

it('rejects invalid audio batches instead of silently truncating uploads', async () => {
  const { validAdminAudioBatch } = await import('@shared/lib/adminFiles');
  const file = { name: 'tone.WAV', size: 4096 };
  expect(validAdminAudioBatch([file])).toBe(true);
  expect(validAdminAudioBatch([{ ...file, size: 0 }])).toBe(false);
  expect(validAdminAudioBatch([file, { ...file, name: 'bad.txt' }])).toBe(false);
  expect(validAdminAudioBatch(Array(51).fill(file))).toBe(false);
  expect(validAdminAudioBatch([file, { ...file, size: 32 * 1024 * 1024 }])).toBe(false);
  expect(files).not.toContain('slice(0, 50)');
});

it('keeps the default log limit on initial and live requests', async () => {
  vi.useFakeTimers();
  const { useAdminQuery } = await import('@shared/lib/useAdminQuery');
  const query = vi.fn(async (limit = 200) => 'limit=' + limit);
  const { refresh } = useAdminQuery(query);
  const cleanups = hooks.effects.map(fn => fn());
  await vi.advanceTimersByTimeAsync(1);
  await refresh();
  cleanups.forEach(fn => fn?.());
  expect(hooks.writes.filter(value => value === 'limit=200')).toHaveLength(2);
});

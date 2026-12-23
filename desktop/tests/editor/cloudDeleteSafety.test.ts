import { expect, it, vi } from 'vitest';
import { createCloudApi } from '@/editor/cloud/cloudApi';

it.each([{ expectedLatestId: 'v-2' }, { expectedVersionCount: 2 }, { expectedLatestId: 'v-2', expectedVersionCount: 2 }])(
  'sends the exact deletion preconditions to a guard-aware route (%j)', async guard => {
    const fetchImpl = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>()
      .mockResolvedValue(Response.json({ deletedCount: 2 }));
    expect(await createCloudApi(fetchImpl).deleteFile('p_1', guard)).toEqual({ deletedCount: 2 });
    const [path, init] = fetchImpl.mock.calls[0];
    const url = new URL(path, 'https://local.test');
    expect(init?.method).toBe('DELETE');
    expect(url.pathname).toBe('/api/editor/files/p_1');
    expect(Object.fromEntries(url.searchParams)).toEqual(
      Object.fromEntries(Object.entries(guard).map(([k, v]) => [k, String(v)])));
  },
);

it.each([404, 409])('never falls back to deleting by id when a guarded delete returns %s', async status => {
  const message = status === 409 ? '云端版本已变化，请刷新后再试' : 'not found';
  const fetchImpl = vi.fn(async () => Response.json({ error: message }, { status }));
  await expect(createCloudApi(fetchImpl).deleteFile('p_1', { expectedVersionCount: 1 }))
    .rejects.toMatchObject({ status, message });
  expect(fetchImpl).toHaveBeenCalledTimes(1);
});

it.each([true, false])('forwards the locked last-version result (%s)', async deletedLastVersion => {
  const api = createCloudApi(async () => Response.json({ ok: true, deletedLastVersion }));
  await expect(api.deleteSave('v-1')).resolves.toMatchObject({ deletedLastVersion });
});

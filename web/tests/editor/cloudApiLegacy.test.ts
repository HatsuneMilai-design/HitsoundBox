import { expect, it, vi } from 'vitest';
import { createCloudApi } from '@/editor/cloud/cloudApi';

it('leaves the latest version intact if an older deletion fails across pages', async () => {
  const deleted: string[] = [];
  const api = createCloudApi(async (input, init) => {
    const url = String(input);
    if (init?.method === 'DELETE') {
      if (url.includes('?')) return Response.json({ error: 'not found' }, { status: 404 });
      const id = url.split('/').at(-1)!;
      deleted.push(id);
      return id === 'mid' ? Response.json({ error: 'failed' }, { status: 500 }) : Response.json({});
    }
    const last = url.includes('cursor=');
    return Response.json({
      saves: (last ? ['mid', 'old'] : ['new', 'mid']).map(id => ({ id, fileKey: 'f' })),
      nextCursor: last ? null : 'next',
    });
  });
  await expect(api.deleteFile('f')).rejects.toMatchObject({ status: 500 });
  expect(deleted).toEqual(['old', 'mid']);
});

it('never falls back from a guarded delete on a legacy Worker', async () => {
  const fetcher = vi.fn(async () => Response.json({ error: 'not found' }, { status: 404 }));
  await expect(createCloudApi(fetcher).deleteFile('f', {
    expectedLatestId: 'new', expectedVersionCount: 3,
  })).rejects.toMatchObject({ status: 404 });
  expect(fetcher).toHaveBeenCalledTimes(1);
});

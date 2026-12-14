import { expect, it, vi } from 'vitest';
import { BeatmapDifficultyPages } from '../src/desktop/beatmapDifficultyPages';
import type { DifficultyPageResponse, LocalBeatmapDifficulty } from '../src/desktop/tauriApi';

const turn = () => new Promise<void>(resolve => setTimeout(resolve, 0));
function fixture(total = 50) {
  const pending = new Map<number, (value: DifficultyPageResponse) => void>();
  const fetch = vi.fn((offset: number) => new Promise<DifficultyPageResponse>(resolve => pending.set(offset, resolve)));
  const stale = vi.fn();
  const cache = new BeatmapDifficultyPages(total, 2, fetch, stale);
  const answer = async (offset: number, patch: Partial<DifficultyPageResponse> = {}) => {
    const difficulties = Array.from({ length: Math.min(total - offset, 16) }, (_, i) =>
      ({ path: String(i + offset) }) as LocalBeatmapDifficulty);
    const resolve = pending.get(offset)!;
    pending.delete(offset);
    resolve({ offset, revision: 2, totalDiffs: total, difficulties, error: '', ...patch });
    await turn();
  };
  return { cache, fetch, pending, stale, answer };
}

it('coalesces visible rows and limits parallel reads to the latest viewport', async () => {
  const { cache, fetch, pending, answer } = fixture();
  cache.watch([0, 1, 15, 16, 32]);
  cache.watch([15, 16, 48, 49]);
  expect([...pending.keys()]).toEqual([0, 16]);
  await answer(16);
  expect([...pending.keys()]).toEqual([0, 48]);
  await answer(48);
  expect(cache.row(49)?.path).toBe('49');
  await answer(0);
  cache.watch([0, 16, 48]);
  expect(fetch.mock.calls.flat()).toEqual([0, 16, 48]);
});

it('does not fetch queued pages or refresh an unmounted snapshot when old replies arrive', async () => {
  const { cache, fetch, stale, answer } = fixture();
  cache.watch([0, 16, 32, 48]);
  cache.watch([]);
  await answer(0, { revision: 3 });
  await answer(16, { error: 'stale_catalog' });
  expect(fetch.mock.calls.flat()).toEqual([0, 16]);
  expect(stale).not.toHaveBeenCalled();
  expect(cache.row(0)).toBeUndefined();
});

it('rejects truncated and wrong-revision replies, recovers ordinary errors and allows manual refresh', async () => {
  const { cache, stale, answer } = fixture();
  cache.watch([16]);
  await answer(16, { difficulties: [] });
  expect(cache.error(16)).toBeTruthy();
  expect(stale).not.toHaveBeenCalled();
  cache.retry(16);
  await answer(16, { revision: 1 });
  expect(cache.row(16)).toBeUndefined();
  expect(stale.mock.calls).toEqual([[false]]);
  cache.retry(16);
  expect(stale.mock.calls).toEqual([[false], [true]]);
  await answer(16);
  expect(cache.error(16)).toBeUndefined();
  expect(cache.row(16)?.path).toBe('16');
});

it('keeps eight cached pages, reusing recent ones and reloading an evicted page', async () => {
  const { cache, fetch, answer } = fixture(160);
  for (let start = 0; start <= 128; start += 16) {
    cache.watch([start]);
    await answer(start);
  }
  cache.watch([16, 128]);
  expect(fetch).toHaveBeenCalledTimes(9);
  expect(cache.row(0)).toBeUndefined();
  cache.watch([0]);
  expect(fetch).toHaveBeenCalledTimes(10);
  await answer(0);
  expect(cache.row(0)?.path).toBe('0');
});

it('uses the legacy ABI on older shells and preserves path/default/recommendation selection', async () => {
  const { getBootstrapInfo, queryLocalBeatmapDifficultyPage, queryLocalBeatmapPage } = await import('../src/desktop/tauriApi');
  const query = { songsFolder: 'Songs', expression: '', modeFilter: -1, statusFilter: 0, sortBy: 'title' };
  const difficulties = Array.from({ length: 50 }, (_, i) => ({ path: String(i), version: String(i), mode: i === 49 ? 3 : 0, stars: i }));
  const denied = Error('query_local_beatmap_summary_page_cmd not allowed by ACL');
  let supportsPaging = false;
  const invoke = vi.fn(async (cmd: string) => {
    if (cmd === 'get_bootstrap_info') return supportsPaging ? { catalogDifficultyPaging: true } : {};
    if (cmd === 'query_local_beatmap_page_cmd') return { revision: 8, sets: [{
      setKey: 'a', representative: difficulties[0], coverDiff: difficulties[1], difficulties,
    }] };
    throw denied;
  });
  vi.stubGlobal('window', { __TAURI_INTERNALS__: { invoke } });
  try {
    await getBootstrapInfo();
    const { sets: [group] } = await queryLocalBeatmapPage({ ...query, offset: 0, limit: 40 });
    expect(group.difficultyCount).toBe(50);
    expect(group.defaultDifficulty.path).toBe('49');
    expect(group.previewVersions).toHaveLength(14);
    const detail = { ...query, revision: 8, offset: 0, limit: 16 };
    const restored = await queryLocalBeatmapDifficultyPage(group, { ...detail, path: '37' });
    expect(restored.offset).toBe(32);
    expect(restored.difficulties[5].path).toBe('37');
    const recommended = await queryLocalBeatmapDifficultyPage(group, { ...detail, limit: 1, recommended: true });
    expect(recommended.difficulties[0].path).toBe('48');
    expect(invoke.mock.calls.map(call => call[0])).toEqual(['get_bootstrap_info', 'query_local_beatmap_page_cmd']);
    supportsPaging = true;
    await getBootstrapInfo();
    await expect(queryLocalBeatmapPage({ ...query, offset: 0, limit: 40 })).rejects.toBe(denied);
    expect(invoke.mock.calls.at(-1)?.[0]).toBe('query_local_beatmap_summary_page_cmd');
  } finally { vi.unstubAllGlobals(); }
});

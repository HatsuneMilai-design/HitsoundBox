import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BeatmapLinkInput } from '@/editor/BeatmapLinkInput';
import { parseBeatmapDownloadLink, type BeatmapArchiveDownload } from '@/lib/beatmapDownload';
import { getBeatmapEditorIntent, queueBeatmapEditorIntent, queueBeatmapOszEditorIntent, takeBeatmapEditorIntent } from '@/lib/beatmapLinkIntent';
import { setLeaveGuard } from '@/lib/leaveGuard';
import { modQueueSubmissionOszUrl } from '@/lib/modQueueApi';
import { newcomerEventSubmissionOszUrl } from '@/lib/newcomerEventApi';
import { eventSubmissionOszUrl } from '@/lib/eventPostsApi';
import { useStore } from '@/store';
import type { User } from '@/types';

const h = vi.hoisted(() => ({ effects: [] as { fn: () => void | (() => void); deps: unknown[] }[], download: vi.fn() }));
vi.mock('react', async (original) => ({ ...await original<typeof import('react')>(),
  useState: (value: unknown) => [typeof value === 'function' ? (value as () => unknown)() : value, () => {}],
  useRef: (value: unknown) => ({ current: value }),
  useEffect: (fn: () => void | (() => void), deps: unknown[]) => { h.effects.push({ fn, deps }); },
  useSyncExternalStore: (_subscribe: unknown, get: () => unknown) => get(),
}));
vi.mock('@/lib/beatmapDownload', async (original) => ({ ...await original<typeof import('@/lib/beatmapDownload')>(), downloadBeatmapArchive: h.download }));
vi.mock('@/lib/usePresence', () => ({ usePresence: () => ({ value: null, state: 'entered' }) }));
vi.mock('@/lib/beatmapDownloadHistory', () => ({ readBeatmapDownloadHistory: () => [], recordBeatmapDownloadHistory: () => [], clearBeatmapDownloadHistory: () => {}, removeBeatmapDownloadHistory: () => [] }));

const deferred = <T>() => { let resolve!: (v: T) => void; const promise = new Promise<T>((r) => { resolve = r; }); return { promise, resolve }; };
const archive = (): BeatmapArchiveDownload => { const target = parseBeatmapDownloadLink('https://osu.ppy.sh/s/39804'); return { target, url: target.url, filename: '39804.osz', blob: new Blob(['zip']) }; };
const tick = async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); };
function effect(ready = true, onImport: () => Promise<'loaded' | 'cancelled' | 'failed'> = vi.fn(async () => 'loaded' as const),
  onIntentStart = vi.fn(), onSeekToTime = vi.fn()) {
  h.effects = [];
  BeatmapLinkInput({ ready, onImport, onIntentStart, onSeekToTime, onImportBusyChange: () => {} });
  return h.effects.find((e) => e.deps.length === 2 && typeof (e.deps[0] as { getSnapshot?: unknown })?.getSnapshot === 'function')!.fn;
}
const account = (id: number, osuId: number): User => ({
  id, osu_id: osuId, username: 'user' + id, avatar: '', profile_url: '', country: '', pp: null,
  accuracy: null, rank: null, bio: '', role: 'user', status: 'normal', status_reason: '', created_at: '',
});
const owner = account(11, 201), other = account(12, 202);
const queueSource = { kind: 'event_review', accountId: owner.osu_id, postId: 'post', submissionId: 'sub' } as const;
let page: EventTarget;
beforeEach(() => {
  takeBeatmapEditorIntent(); h.download.mockReset(); useStore.setState({ view: 'editor', user: null });
  page = new EventTarget();
  vi.stubGlobal('window', { addEventListener: page.addEventListener.bind(page), removeEventListener: page.removeEventListener.bind(page) });
});
afterEach(() => { vi.unstubAllGlobals(); takeBeatmapEditorIntent(); });

describe('实际链接输入effect的推荐意图离开生命周期', () => {
  it('导入尚未结束时实际离开立即清意图，卸载后迟到完成不会重放', async () => {
    queueBeatmapEditorIntent(archive().url);
    h.download.mockResolvedValue(archive());
    const importing = deferred<'loaded'>(); const onImport = vi.fn(() => importing.promise);
    const cleanup = effect(true, onImport)() as () => void;
    await tick(); expect(onImport).toHaveBeenCalledOnce();
    useStore.getState().setView('library'); cleanup();
    expect(getBeatmapEditorIntent()).toBeNull();
    importing.resolve('loaded'); await tick(); expect(getBeatmapEditorIntent()).toBeNull();
  });
  it('pagehide立即清尚在等待的请求；初始化尚未就绪也清除意图', async () => {
    for (const ready of [true, false]) {
      queueBeatmapEditorIntent(archive().url);
      h.download.mockReturnValue(new Promise(() => {}));
      const cleanup = effect(ready)() as () => void;
      page.dispatchEvent(new Event('pagehide'));
      expect(getBeatmapEditorIntent()).toBeNull(); cleanup();
    }
  });
  it('StrictMode cleanup不会消费意图，重新setup可继续，同ID迟到请求不会清新setup', async () => {
    const intent = queueBeatmapEditorIntent(archive().url);
    const first = deferred<BeatmapArchiveDownload>(); const second = deferred<BeatmapArchiveDownload>();
    h.download.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const setup = effect(); const cleanupFirst = setup() as () => void; cleanupFirst();
    expect(getBeatmapEditorIntent()).toEqual(intent);
    const cleanupSecond = setup() as () => void;
    expect(h.download).toHaveBeenCalledTimes(2);
    first.resolve(archive()); await tick(); expect(getBeatmapEditorIntent()).toEqual(intent);
    second.resolve(archive()); await tick(); expect(getBeatmapEditorIntent()).toBeNull(); cleanupSecond();
  });
  it('取消离开守卫后保留当前意图；旧组件离开不能清除后来排入的新ID', async () => {
    queueBeatmapEditorIntent(archive().url); h.download.mockReturnValue(new Promise(() => {}));
    const cleanup = effect()() as () => void;
    const release = setLeaveGuard(() => true);
    useStore.getState().setView('library'); expect(getBeatmapEditorIntent()).not.toBeNull(); release();
    const next = queueBeatmapEditorIntent('https://osu.ppy.sh/beatmapsets/2');
    useStore.getState().setView('library'); expect(getBeatmapEditorIntent()).toEqual(next); cleanup(); await tick();
  });
});

it.each(['loaded','cancelled','failed'] as const)('commits the intent and seek only after a successful import (%s)', async outcome => {
  useStore.setState({ user: owner });
  const intent = queueBeatmapEditorIntent(archive().url, queueSource, 123);
  h.download.mockResolvedValue(archive());
  const pending = deferred<typeof outcome>();
  const start = vi.fn(), seek = vi.fn();
  const onImport = vi.fn(() => pending.promise);
  const cleanup = effect(true, onImport, start, seek)() as () => void;
  await tick();
  expect(onImport).toHaveBeenCalledOnce();
  expect(start).not.toHaveBeenCalled();
  expect(seek).not.toHaveBeenCalled();
  pending.resolve(outcome);
  await tick();
  expect(start).toHaveBeenCalledTimes(Number(outcome === 'loaded'));
  expect(seek).toHaveBeenCalledTimes(Number(outcome === 'loaded'));
  if (outcome === 'loaded') { expect(start).toHaveBeenCalledWith(intent); expect(seek).toHaveBeenCalledWith(123); }
  cleanup();
});

it('drops a different account’s queued link before downloading or importing', async () => {
  useStore.setState({ user: owner });
  queueBeatmapEditorIntent(archive().url, queueSource, 123);
  useStore.setState({ user: other });
  const onImport = vi.fn(async () => 'loaded' as const), start = vi.fn(), seek = vi.fn();
  const cleanup = effect(true, onImport, start, seek)() as () => void;
  try {
    await tick();
    expect(getBeatmapEditorIntent()).toBeNull();
    expect(h.download).not.toHaveBeenCalled();
    expect(onImport).not.toHaveBeenCalled();
    expect(start).not.toHaveBeenCalled();
    expect(seek).not.toHaveBeenCalled();
  } finally { cleanup(); }
});

it('does not commit a successful import that finishes after its owner switches accounts', async () => {
  useStore.setState({ user: owner });
  queueBeatmapEditorIntent(archive().url, queueSource, 123);
  h.download.mockResolvedValue(archive());
  const pending = deferred<'loaded'>();
  const onImport = vi.fn(() => pending.promise), start = vi.fn(), seek = vi.fn();
  const cleanup = effect(true, onImport, start, seek)() as () => void;
  try {
    await tick(); expect(onImport).toHaveBeenCalledOnce();
    useStore.setState({ user: other });
    expect(getBeatmapEditorIntent()).toBeNull();
    pending.resolve('loaded'); await tick();
    expect(start).not.toHaveBeenCalled();
    expect(seek).not.toHaveBeenCalled();
  } finally { cleanup(); }
});

it.each(['unmount', 'leave', 'account', 'pagehide'])('aborts the queue attachment fetch on %s', async (event) => {
  useStore.setState({ user: owner });
  const intent = queueBeatmapOszEditorIntent('/api/attachment', 'map.osz', { source: queueSource });
  let signal: AbortSignal | null = null;
  vi.stubGlobal('fetch', (_url: string, init: RequestInit) => {
    signal = init.signal!;
    return new Promise<Response>((_, reject) => signal!.addEventListener('abort', () => reject(signal!.reason)));
  });
  const onImport = vi.fn(async () => 'loaded' as const);
  const cleanup = effect(true, onImport)() as () => void;
  if (event === 'leave') useStore.getState().setView('library');
  if (event === 'account') useStore.setState({ user: other });
  if (event === 'pagehide') page.dispatchEvent(new Event('pagehide'));
  if (event === 'unmount') cleanup();
  expect(signal).toMatchObject({ aborted: true });
  await tick();
  expect(onImport).not.toHaveBeenCalled();
  expect(getBeatmapEditorIntent()).toEqual(event === 'unmount' ? intent : null);
  if (event !== 'unmount') cleanup();
});

it.each([
  { url: modQueueSubmissionOszUrl('sub'), source: { kind: 'mod_queue' as const, accountId: null, ownerOsuId: 8, submissionId: 'sub' } },
  { url: eventSubmissionOszUrl('post', 'sub'), source: { ...queueSource, accountId: null } },
])('imports a queue attachment as a guest ($url)', async ({ url, source }) => {
  const intent = queueBeatmapOszEditorIntent(url, 'map.osz', { accountId: null, source });
  const fetcher = vi.fn().mockResolvedValue(new Response('zip'));
  vi.stubGlobal('fetch', fetcher);
  const onImport = vi.fn(async () => 'loaded' as const);
  const onStart = vi.fn();
  const cleanup = effect(true, onImport, onStart)() as () => void;
  try {
    await tick();
    expect(fetcher).toHaveBeenCalledWith(url, expect.anything());
    expect(onImport).toHaveBeenCalledWith(expect.objectContaining({ name: 'map.osz', size: 3 }), expect.anything());
    expect(onStart).toHaveBeenCalledWith(intent);
  } finally { cleanup(); }
});

it.each([
  { url: modQueueSubmissionOszUrl('sub'), source: { kind: 'mod_queue' as const, accountId: owner.osu_id, ownerOsuId: 8, submissionId: 'sub' } },
  { url: newcomerEventSubmissionOszUrl('sub'), source: undefined },
  { url: eventSubmissionOszUrl('post', 'sub'), source: queueSource },
])('delivers the generated attachment URL and cancels its body before import on account change ($url)', async ({ url, source }) => {
  useStore.setState({ user: owner });
  queueBeatmapOszEditorIntent(url, 'map.osz', { accountId: owner.osu_id, source });
  const started = deferred<AbortSignal>(), closed = vi.fn();
  const fetcher = vi.fn((_url: string, { signal }: { signal: AbortSignal }) => {
    const body = new ReadableStream({ start(controller) {
      controller.enqueue(new Uint8Array([80, 75, 3, 4]));
      signal.addEventListener('abort', () => { closed(); controller.error(signal.reason); });
    } });
    started.resolve(signal);
    return Promise.resolve(new Response(body));
  });
  vi.stubGlobal('fetch', fetcher);
  const onImport = vi.fn(async () => 'loaded' as const);
  const cleanup = effect(true, onImport)() as () => void;
  try {
    const signal = await started.promise;
    expect(fetcher).toHaveBeenCalledWith(url, { credentials: 'include', signal });
    useStore.setState({ user: other });
    expect(closed).toHaveBeenCalledOnce();
    await tick();
    expect(onImport).not.toHaveBeenCalled();
    expect(getBeatmapEditorIntent()).toBeNull();
  } finally { cleanup(); }
});

it('discards a queued newcomer attachment when the account changed before the editor mounted', async () => {
  useStore.setState({ user: other });
  queueBeatmapOszEditorIntent(newcomerEventSubmissionOszUrl('sub'), 'map.osz', { accountId: owner.osu_id });
  const fetcher = vi.fn(); vi.stubGlobal('fetch', fetcher);
  const cleanup = effect()() as () => void;
  try {
    expect(getBeatmapEditorIntent()).toBeNull();
    expect(fetcher).not.toHaveBeenCalled();
  } finally { cleanup(); }
});

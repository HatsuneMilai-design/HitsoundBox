import type { ReactElement, ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import SoundCard from '@/components/SoundCard';
import type { SoundEntry } from '@/types';

const harness = vi.hoisted(() => ({
  cursor: 0, values: [] as unknown[], refCursor: 0, refs: [] as { current: unknown }[],
  effectCursor: 0, effects: [] as { deps?: readonly unknown[]; cleanup?: () => void }[],
  jobs: [] as (() => void)[], store: {} as Record<string, unknown>,
  getAudioBlob: vi.fn(), getPeaks: vi.fn(), decodePeaks: vi.fn(), putPeaks: vi.fn(), recordPlay: vi.fn(), nextTs: 1,
  audio: { src: '', volume: 1, play: vi.fn(), pause: vi.fn(), load: vi.fn(), removeAttribute: vi.fn() },
  createObjectURL: vi.fn(), revokeObjectURL: vi.fn(),
}));
vi.mock('react', async (importOriginal) => ({
  ...await importOriginal<typeof import('react')>(),
  useState: (initial: unknown) => {
    const index = harness.cursor++;
    if (!(index in harness.values)) harness.values[index] = initial;
    return [harness.values[index], (next: unknown) => {
      harness.values[index] = typeof next === 'function' ? (next as (value: unknown) => unknown)(harness.values[index]) : next;
    }];
  },
  useRef: (initial: unknown) => harness.refs[harness.refCursor++] ??= { current: initial },
  useEffect: (effect: () => void | (() => void), deps?: readonly unknown[]) => {
    const index = harness.effectCursor++;
    const previous = harness.effects[index];
    if (deps && previous?.deps && deps.length === previous.deps.length
      && deps.every((dep, i) => Object.is(dep, previous.deps![i]))) return;
    harness.jobs.push(() => {
      previous?.cleanup?.();
      const cleanup = effect();
      harness.effects[index] = { deps, cleanup: typeof cleanup === 'function' ? cleanup : undefined };
    });
  },
}));
vi.mock('@/store', () => ({ useStore: Object.assign(
  (selector: (state: unknown) => unknown) => selector(harness.store), { getState: () => harness.store },
) }));
vi.mock('../../packages/shared/src/platform/adapter', () => ({ getPlatformAdapter: () => ({
  getAudioBlob: harness.getAudioBlob, getPeaks: harness.getPeaks, decodePeaks: harness.decodePeaks, putPeaks: harness.putPeaks,
}) }));
vi.mock('@/lib/playStats', () => ({ recordPlay: harness.recordPlay }));
vi.mock('@/components/social/widgets', () => ({ FavoriteButton: () => null }));
vi.mock('wavesurfer.js', () => ({ default: { create: () => { throw new Error('首页不能再挂载波形'); } } }));

const sound: SoundEntry = { name: 'clap.wav', path: 'fx/clap.wav', category: 'fx', baseUrl: '/community/5', format: 'wav', size: 8, duration: 1.234, tags: ['清脆'] };
const peaks = { peaks: [[0.2, -0.6]], duration: 1.234, normGain: 0.7, ts: 1 };
let activeSound = sound;
let activeFavorite: Parameters<typeof SoundCard>[0]['favorite'];
function flatten(node: ReactNode): ReactElement<Record<string, unknown>>[] {
  if (Array.isArray(node)) return node.flatMap(flatten);
  if (!node || typeof node !== 'object' || !('props' in node)) return [];
  const element = node as ReactElement<Record<string, unknown>>;
  return [element, ...flatten(element.props.children as ReactNode)];
}
function card(candidate = activeSound, favorite = activeFavorite): ReactElement<Record<string, unknown>> {
  activeSound = candidate;
  activeFavorite = favorite;
  harness.cursor = harness.refCursor = harness.effectCursor = 0;
  const rendered = SoundCard({ sound: candidate, favorite });
  const element = rendered.type === Symbol.for('react.fragment')
    ? (rendered.props.children as ReactElement<Record<string, unknown>>[])[0]
    : rendered;
  for (const node of flatten(element)) {
    const ref = node.props.ref as { current: unknown } | undefined;
    if (ref && ref.current === null) ref.current = node.type === 'audio' ? harness.audio : {};
  }
  harness.jobs.splice(0).forEach((job) => job());
  return element;
}
async function settle() {
  for (let i = 0; i < 20; i++) await Promise.resolve();
  card();
  for (let i = 0; i < 20; i++) await Promise.resolve();
  card();
}
function clickPlay() {
  const button = flatten(card()).find((node) => node.props['aria-label'] === '试听 clap.wav');
  (button!.props.onClick as (event: { stopPropagation(): void }) => void)({ stopPropagation() {} });
  card();
}
beforeEach(() => {
  harness.cursor = harness.refCursor = harness.effectCursor = 0;
  harness.values = []; harness.refs = []; harness.effects = []; harness.jobs = [];
  activeSound = sound;
  activeFavorite = undefined;
  harness.store = {
    volume: 0.8, selectedSound: null, playingPath: null, playRequest: null, communityLibraries: [],
    setSelectedSound: (value: SoundEntry) => { harness.store.selectedSound = value; },
    setPlayingPath: (value: string | null) => { harness.store.playingPath = value; },
    requestPlay: (path: string) => { harness.store.playRequest = { path, ts: harness.nextTs++ }; },
    clearPlayRequest: (path: string) => { if ((harness.store.playRequest as { path: string } | null)?.path === path) harness.store.playRequest = null; },
  };
  harness.getAudioBlob.mockReset().mockResolvedValue(new Blob(['audio']));
  harness.getPeaks.mockReset().mockResolvedValue(undefined);
  harness.decodePeaks.mockReset().mockResolvedValue(peaks);
  harness.putPeaks.mockReset().mockResolvedValue(undefined);
  harness.recordPlay.mockReset();
  harness.audio.src = ''; harness.audio.volume = 1;
  harness.audio.play.mockReset().mockResolvedValue(undefined);
  harness.audio.pause.mockReset(); harness.audio.load.mockReset(); harness.audio.removeAttribute.mockReset();
  harness.createObjectURL.mockReset().mockReturnValue('blob:explicit-audition'); harness.revokeObjectURL.mockReset();
  vi.spyOn(URL, 'createObjectURL').mockImplementation(harness.createObjectURL);
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(harness.revokeObjectURL);
  vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} });
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe('首页音效卡片显式试听', () => {
  it('浏览或选择卡片不取音频、不读峰值，不再初始化波形', async () => {
    const element = card(); await settle();
    (element.props.onClick as () => void)();
    expect(harness.getAudioBlob).not.toHaveBeenCalled();
    expect(harness.getPeaks).not.toHaveBeenCalled();
    expect(harness.decodePeaks).not.toHaveBeenCalled();
    const media = flatten(element).find((node) => node.type === 'audio');
    expect(media).toBeUndefined();
  });

  it('保留文件名、格式、大小、标签、下载、收藏，A/B 对比按钮已删除', () => {
    const nodes = flatten(card());
    const labels = nodes.flatMap((node) => typeof node.props.children === 'string' ? [node.props.children] : []);
    expect(labels).toContain('clap.wav'); expect(labels).toContain('清脆');
    expect(nodes.find((node) => node.props.download === 'clap.wav')?.props.href).toBe('/api/libraries/5/file/download?path=fx%2Fclap.wav');
    expect(nodes.find((node) => node.props.targetType === 'file')?.props.targetId).toBe('5:fx/clap.wav');
    expect(nodes.some((node) => String(node.props['aria-label'] ?? '').includes('对比'))).toBe(false);
  });

  it('首次试听才加载音频，沿用缓存和归一化，结束后不会自动播放下一个', async () => {
    card(); await settle(); clickPlay(); await settle();
    expect(harness.getAudioBlob).toHaveBeenCalledTimes(1);
    expect(harness.decodePeaks).toHaveBeenCalledTimes(1);
    expect(harness.putPeaks).toHaveBeenCalledWith('/community/5/fx/clap.wav', peaks);
    expect(harness.audio.src).toBe('blob:explicit-audition');
    expect(harness.audio.play).toHaveBeenCalledTimes(1);
    expect(harness.audio.volume).toBeCloseTo(0.8 * 0.7);
    expect(harness.recordPlay.mock.calls).toEqual([[5, 'fx/clap.wav']]);
    const request = harness.store.playRequest;
    const media = flatten(card()).find((node) => node.type === 'audio')!;
    (media.props.onEnded as () => void)();
    expect(harness.store.playingPath).toBeNull();
    expect(harness.store.playRequest).toBe(request);
  });

  it('新播放请求取代未加载完成的旧卡片，旧音频完成后不能出声或计数', async () => {
    let finish!: (blob: Blob) => void;
    harness.getAudioBlob.mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
    card(); clickPlay();
    harness.store.playRequest = { path: '/community/6|other.wav', ts: harness.nextTs++ };
    harness.store.playingPath = '/community/6|other.wav'; card();
    finish(new Blob(['audio'])); await settle();
    expect(harness.audio.play).not.toHaveBeenCalled();
    expect(harness.recordPlay).not.toHaveBeenCalled();
  });

  it('暂停正在准备的音效后，迟到的下载不会开始播放', async () => {
    let finish!: (blob: Blob) => void;
    harness.getAudioBlob.mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
    card(); clickPlay();
    const pause = flatten(card()).find((node) => node.props['aria-label'] === '暂停 clap.wav');
    (pause!.props.onClick as (event: { stopPropagation(): void }) => void)({ stopPropagation() {} });
    card(); finish(new Blob(['audio'])); await settle();
    expect(harness.audio.play).not.toHaveBeenCalled();
    expect(harness.store.playingPath).toBeNull();
  });

  it('库元数据晚到不会取消同一条仍在加载的试听', async () => {
    let finish!: (blob: Blob) => void;
    harness.getAudioBlob.mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
    card({ ...sound, baseUrl: undefined }); clickPlay();
    harness.store.communityLibraries = [{ id: 99, is_system: 1 }];
    card(); finish(new Blob(['audio'])); await settle();
    expect(harness.audio.play).toHaveBeenCalledTimes(1);
    expect(harness.recordPlay.mock.calls).toEqual([[99, 'fx/clap.wav']]);
  });

  it('试听加载失败后允许显式重试，音量更改即时同步原生播放器', async () => {
    harness.getAudioBlob.mockRejectedValueOnce(new Error('暂时离线'));
    card(); clickPlay(); await settle();
    expect(harness.store.playingPath).toBeNull();
    expect(harness.recordPlay).not.toHaveBeenCalled();
    clickPlay(); await settle();
    expect(harness.audio.play).toHaveBeenCalledTimes(1);
    harness.store.volume = 0.3; card();
    expect(harness.audio.volume).toBeCloseTo(0.3 * 0.7);
  });

  it('旧 play Promise 迟到时不会暂停同一音效的新一次显式试听', async () => {
    let finishOld!: () => void;
    harness.audio.play.mockImplementationOnce(() => new Promise<void>((resolve) => { finishOld = resolve; }));
    card(); clickPlay(); await settle();
    const pause = flatten(card()).find((node) => node.props['aria-label'] === '暂停 clap.wav')!;
    (pause.props.onClick as (event: { stopPropagation(): void }) => void)({ stopPropagation() {} });
    card(); clickPlay(); await settle();
    const pausesBeforeLateFinish = harness.audio.pause.mock.calls.length;
    finishOld(); await settle();
    expect(harness.audio.pause).toHaveBeenCalledTimes(pausesBeforeLateFinish);
    expect(harness.recordPlay).toHaveBeenCalledTimes(1);
    expect(harness.store.playingPath).toBe('/community/5|fx/clap.wav');
  });

  it('重复试听复用音源，卸载释放临时地址并停止声音', async () => {
    card(); clickPlay(); await settle();
    const media = flatten(card()).find((node) => node.type === 'audio')!;
    (media.props.onEnded as () => void)(); card(); clickPlay(); await settle();
    expect(harness.getAudioBlob).toHaveBeenCalledTimes(1);
    expect(harness.createObjectURL).toHaveBeenCalledTimes(1);
    expect(harness.audio.play).toHaveBeenCalledTimes(2);
    harness.effects.forEach((effect) => effect.cleanup?.());
    expect(harness.revokeObjectURL).toHaveBeenCalledWith('blob:explicit-audition');
    expect(harness.audio.pause).toHaveBeenCalled();
    expect(harness.store.playingPath).toBeNull();
  });
  it('卸载后再挂载（离开首页再回来 / 列表滚出再滚回）不会重播上一次试听', async () => {
    card(); clickPlay(); await settle();
    expect(harness.audio.play).toHaveBeenCalledTimes(1);
    // 卸载：执行全部清理，丢弃卡片自身状态
    harness.effects.forEach((effect) => effect.cleanup?.());
    harness.values = []; harness.refs = []; harness.effects = []; harness.jobs = [];
    expect(harness.store.playRequest).toBeNull();
    // 重新挂载
    card(); await settle();
    expect(harness.audio.play).toHaveBeenCalledTimes(1);
    expect(harness.getAudioBlob).toHaveBeenCalledTimes(1);
    expect(harness.store.playingPath).toBeNull();
  });

  it('卸载时不清掉别的音效的播放请求', () => {
    card();
    harness.store.playRequest = { path: 'other|x.wav', ts: 99 };
    harness.effects.forEach((effect) => effect.cleanup?.());
    expect(harness.store.playRequest).toEqual({ path: 'other|x.wav', ts: 99 });
  });
});

describe('收藏音效侧栏复用', () => {
  it('直接提供试听、下载、取消收藏，只有文件名打开目录', async () => {
    const open = vi.fn();
    const changed = vi.fn();
    const element = card(sound, { targetId: '5:fx/clap.wav', libraryName: '音效库', onOpen: open, onChange: changed });
    expect(element.props.onClick).toBeUndefined();
    const nodes = flatten(element);
    const title = nodes.find((node) => node.props.className === 'profile-favorite-filename')!;
    (title.props.onClick as () => void)();
    expect(open).toHaveBeenCalledOnce();
    const favorite = nodes.find((node) => node.props.targetType === 'file')!;
    expect(favorite.props).toMatchObject({ targetId: '5:fx/clap.wav', initialFavorited: true, onToggleConfirmed: changed });
    const download = nodes.find((node) => node.props['aria-label'] === '下载 clap.wav')!;
    expect(download.props.href).toBe('/api/libraries/5/file/download?path=fx%2Fclap.wav');
    clickPlay(); await settle();
    expect(open).toHaveBeenCalledTimes(1);
    expect(harness.audio.play).toHaveBeenCalledOnce();
    expect(harness.store.playingPath).toBe('favorite:5:fx/clap.wav');
  });
  it('官方静态音效提供规范收藏ID，并保留静态下载', () => {
    harness.store.communityLibraries = [{ id: 2, is_system: 1 }];
    const staticSound = { ...sound, path: 'drum/hitclap.wav', baseUrl: '/samples/official/v2' };
    const nodes = flatten(card(staticSound));
    expect(nodes.find((node) => node.props.targetType === 'file')?.props.targetId).toBe('2:__stable__/drum/hitclap.wav');
    expect(nodes.find((node) => node.props['aria-label'] === '下载 clap.wav')?.props.href).toBe('/samples/official/v2/drum/hitclap.wav');
  });
  it('同一音源的旧收藏别名分别登记试听身份', () => {
    const favorite = { targetId: '2:drum/hitclap.wav', libraryName: '官方音效库', onOpen: vi.fn(), onChange: vi.fn() };
    expect(card(sound, favorite).props['data-sound']).toBe('favorite:2:drum/hitclap.wav');
    expect(card(sound, { ...favorite, targetId: '2:__stable__/drum/hitclap.wav' }).props['data-sound']).toBe('favorite:2:__stable__/drum/hitclap.wav');
  });
});

it('keeps one audition through metadata updates and clears playing on pause', async () => {
  card(); clickPlay(); await settle();
  harness.audio.pause.mockClear();
  const refreshed = card({ ...sound, tags: ['new'] });
  expect(refreshed.props['data-playing']).toBe(true);
  expect(harness.audio.pause).not.toHaveBeenCalled();
  expect(harness.audio.play).toHaveBeenCalledOnce();
  const media = flatten(refreshed).find(node => node.type === 'audio')!;
  (media.props.onPause as (event: unknown) => void)?.({ currentTarget: { paused: true } });
  expect(card().props['data-playing']).toBeFalsy();
});

it('finishes a pending audition after an equivalent request and tag refresh', async () => {
  let finish!: (blob: Blob) => void;
  harness.getAudioBlob.mockImplementation(() => new Promise(resolve => { finish = resolve; }));
  card(); clickPlay();
  harness.store.playRequest = structuredClone(harness.store.playRequest);
  card({ ...sound, tags: ['updated'] });
  finish(new Blob(['audio']));
  await settle();
  expect(harness.audio.play).toHaveBeenCalledOnce();
});

it('clears the playing marker when the active request is withdrawn', async () => {
  card(); clickPlay(); await settle();
  harness.audio.pause.mockClear();
  harness.store.playRequest = null;
  card(); await settle();
  expect(harness.audio.pause).toHaveBeenCalled();
  expect(card().props['data-playing']).toBeFalsy();
});

it('clamps audio element volume to [0, 1] and ignores stale onError when no active objectUrl', async () => {
  harness.decodePeaks.mockResolvedValueOnce({ peaks: [[0.2]], duration: 1, normGain: 1.5, ts: 1 });
  harness.store.volume = 1;
  card(); clickPlay(); await settle();
  expect(harness.audio.volume).toBe(1);

  // Changing volume beyond 1 still clamps safely
  harness.store.volume = 1.2;
  card();
  expect(harness.audio.volume).toBe(1);

  // Unmount cleanup clears objectUrlRef; a subsequent stale onError must not set failed=true
  harness.effects.forEach((effect) => effect.cleanup?.());
  const media = flatten(card()).find((node) => node.type === 'audio');
  if (media?.props.onError) {
    (media.props.onError as () => void)();
  }
  const renderedAfter = flatten(card());
  expect(renderedAfter.some((node) => node.props.children === '试听失败，可重试或下载')).toBe(false);
});

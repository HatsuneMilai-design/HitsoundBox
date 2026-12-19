import { isValidElement, type ReactNode } from 'react';
import { beforeEach, expect, it, vi } from 'vitest';
import SoundCard from '@/components/SoundCard';
import type { SoundEntry } from '@/types';

const h = vi.hoisted(() => ({
  cursor: 0, values: [] as unknown[], start: vi.fn(), stop: vi.fn(),
  store: { communityLibraries: [], selectedSound: null, volume: 1,
    playingPath: '/community/5|fx/clap.wav' as string | null,
    playRequest: { path: '/community/5|fx/clap.wav', ts: 1 } as { path: string; ts: number } | null,
    setPlayingPath(path: string | null) { h.store.playingPath = path; }, clearPlayRequest: vi.fn() },
}));
vi.mock('react', async original => ({
  ...await original<object>(),
  useState: (v: unknown) => { const i = h.cursor++; return [h.values[i] ??= v, (x: unknown) => { h.values[i] = x; }]; },
  useRef: (current: unknown) => h.values[h.cursor++] ??= { current },
  useEffect: (run: () => unknown, deps: unknown[]) => {
    const i = h.cursor++, old = h.values[i] as { deps: unknown[]; cleanup?: () => void } | undefined;
    if (old && deps.every((v, j) => v === old.deps[j])) return;
    old?.cleanup?.();
    h.values[i] = { deps, cleanup: run() };
  },
}));
vi.mock('@/store', () => ({ useStore: Object.assign((select: (state: typeof h.store) => unknown) => select(h.store), { getState: () => h.store }) }));
vi.mock('@/lib/audio/audition', () => ({ startSoundCardPlayback: h.start }));
vi.mock('@/lib/mascotEditorBridge', () => ({ emitMascotSoundEvent: vi.fn() }));
vi.mock('@/components/social/widgets', () => ({ FavoriteButton: () => null }));

beforeEach(() => {
  vi.clearAllMocks();
  h.values = [];
  h.store.playingPath = '/community/5|fx/clap.wav';
  h.store.playRequest = { path: h.store.playingPath, ts: 1 };
  h.start.mockReturnValue({ stop: h.stop, setVolume: vi.fn() });
});
function card(tags: string[]) {
  h.cursor = 0;
  const sound: SoundEntry = { name: 'clap.wav', path: 'fx/clap.wav', baseUrl: '/community/5',
    category: 'fx', format: 'wav', size: 8, duration: 1, tags };
  const node: ReactNode = SoundCard({ sound }).props.children[0];
  return isValidElement<Record<string, unknown>>(node) && node.props['data-playing'];
}

it('keeps one audition through metadata updates and clears playing on end', () => {
  expect(card([])).toBe(true);
  expect(card(['new'])).toBe(true);
  expect(h.start).toHaveBeenCalledOnce();
  expect(h.stop).not.toHaveBeenCalled();
  h.start.mock.calls[0][0].onEnded();
  expect(card(['new'])).toBeFalsy();
});

it('clears the playing marker when the active request is withdrawn', () => {
  expect(card([])).toBe(true);
  h.store.playRequest = null;
  card([]);
  expect(h.stop).toHaveBeenCalledOnce();
  expect(card([])).toBeFalsy();
});

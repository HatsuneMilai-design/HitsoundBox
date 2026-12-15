import type { ReactElement, ReactNode } from 'react';
import { toast } from 'sonner';
import { beforeEach, expect, it, vi } from 'vitest';
import { BeatmapCard } from '@/components/BeatmapCard';
import type { BeatmapRecommendation } from '@/types';
import { getBeatmapEditorIntent, takeBeatmapEditorIntent } from '@/lib/beatmapLinkIntent';

const h = vi.hoisted(() => ({ navigate: vi.fn(() => true), stop: vi.fn() }));
vi.mock('sonner', () => ({ toast: { info: vi.fn() } }));
vi.mock('react', async original => ({ ...await original<typeof import('react')>(),
  useState: vi.fn(), useRef: (value: unknown) => ({ current: value }), useEffect: vi.fn(),
}));
vi.mock('@/store', () => ({ useStore: { getState: () => ({ setRoute: h.navigate }) } }));
vi.mock('@/lib/beatmapPreview', () => ({ beatmapPreviewId: () => null, stopBeatmapPreview: h.stop }));
vi.mock('@/components/social/widgets', () => ({ FavoriteButton: () => null }));

const rec = { id: 1, user_id: 2, beatmapset_id: 39804, beatmap_id: null, title: 'Test song', artist: 'Artist', mapper: 'Mapper', difficulty: 'Hard', background: null, preview_url: null, bpm: 180, stars: 4.2, osu_url: 'https://osu.ppy.sh/beatmapsets/39804', created_at: '', owner_username: 'Player' } as BeatmapRecommendation;
function elements(node: ReactNode): ReactElement<Record<string, unknown>>[] {
  if (Array.isArray(node)) return node.flatMap(elements);
  if (!node || typeof node !== 'object' || !('props' in node)) return [];
  const el = node as ReactElement<Record<string, unknown>>;
  return [el, ...elements(el.props.children as ReactNode)];
}
beforeEach(() => {
  vi.clearAllMocks();
  takeBeatmapEditorIntent();
});

it.each(['taiko', 'fruits', 'mania'])('blocks %s double clicks and opens the set from the main action', async mode => {
  const withDiff = { ...rec, difficulties: [
    { id: 1002, version: 'Extra', mode, stars: 5.4, bpm: 180, length_seconds: 95 },
  ] } as BeatmapRecommendation;
  const react = await import('react');
  const state = vi.spyOn(react, 'useState').mockImplementation((initial?: unknown) =>
    [initial === null ? 1002 : initial, vi.fn()]);
  const tree = elements(BeatmapCard({ rec: withDiff, variant: 'profile' }));
  state.mockRestore();
  const row = tree.find(e => typeof e.props.onDoubleClick === 'function' && e.type === 'button')!;
  (row.props.onDoubleClick as () => void)();
  expect(h.navigate).not.toHaveBeenCalled();
  expect(h.stop).not.toHaveBeenCalled();
  expect(getBeatmapEditorIntent()).toBeNull();
  expect(toast.info).toHaveBeenCalledWith('当前编辑器仅支持 osu!standard 难度');
  expect(row.props.title).toBe('编辑器暂仅支持 osu!standard 模式');
  const open = tree.find(e => e.props['aria-label'] === '在编辑器里打开')!;
  (open.props.onClick as () => void)();
  expect(getBeatmapEditorIntent()).toMatchObject({ url: rec.osu_url });
});

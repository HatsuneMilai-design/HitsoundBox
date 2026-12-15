import { createElement, type MouseEvent, type ReactElement, type ReactNode } from 'react';
import { toast } from 'sonner';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { BeatmapCard, AddRecommendationRow } from '@/components/BeatmapCard';
import type { BeatmapRecommendation } from '@/types';
import { getBeatmapEditorIntent, takeBeatmapEditorIntent } from '@/lib/beatmapLinkIntent';
import type { AddRecommendationInput } from '@/lib/api';

const h = vi.hoisted(() => ({ effects: [] as (() => void | (() => void))[], updates: [] as unknown[],
  adaptDevice: false,
  currentPreview: null as number | string | null, togglePreview: vi.fn(),
  navigate: vi.fn(() => true), download: vi.fn(), record: vi.fn(), click: vi.fn(), stop: vi.fn(), createUrl: vi.fn(() => 'blob:download'), revokeUrl: vi.fn(),
}));
vi.mock('sonner', () => ({ toast: { info: vi.fn() } }));
vi.mock('@/lib/useDeviceAdaptation', () => ({ useDeviceAdaptation: () => h.adaptDevice }));
vi.mock('react', async (original) => ({ ...await original<typeof import('react')>(),
  useState: (initial: unknown) => [typeof initial === 'function' ? (initial as () => unknown)() : initial, (value: unknown) => h.updates.push(value)],
  useRef: (value: unknown) => ({ current: value }), useEffect: (fn: () => void | (() => void)) => { h.effects.push(fn); },
}));
vi.mock('@/store', () => ({ useStore: { getState: () => ({ setRoute: h.navigate }) } }));
vi.mock('@/lib/beatmapDownload', () => ({
  parseBeatmapDownloadLink: (url: string) => ({ url, setId: 39804, beatmapId: null }), downloadBeatmapArchive: h.download,
}));
vi.mock('@/lib/beatmapDownloadHistory', () => ({ recordBeatmapDownloadHistory: h.record }));
vi.mock('@/lib/beatmapPreview', () => ({ beatmapPreviewId: () => h.currentPreview, subscribeBeatmapPreview: () => () => {}, toggleBeatmapPreview: h.togglePreview, stopBeatmapPreview: h.stop }));
vi.mock('@/components/social/widgets', () => ({ FavoriteButton: () => null }));
vi.mock('@/components/ui/avatar', () => {
  const Box = ({ children }: { children: ReactNode }) => createElement('span', null, children);
  return { Avatar: Box, AvatarFallback: Box, AvatarImage: () => null };
});
// lookupBeatmapsetApi の呼び出しをモック（ネットワーク外）
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  lookupBeatmapsetApi: vi.fn().mockResolvedValue({ beatmapsetId: 39804, beatmapId: null, title: null, artist: null, difficulties: null }),
}));

const rec = { id: 1, user_id: 2, beatmapset_id: 39804, beatmap_id: null, title: 'Test song', artist: 'Artist', mapper: 'Mapper', difficulty: 'Hard', background: null, preview_url: null, bpm: 180, stars: 4.2, osu_url: 'https://osu.ppy.sh/beatmapsets/39804', created_at: '', owner_username: 'Player' } as BeatmapRecommendation;
function elements(node: ReactNode): ReactElement<Record<string, unknown>>[] {
  if (Array.isArray(node)) return node.flatMap(elements);
  if (!node || typeof node !== 'object' || !('props' in node)) return [];
  const el = node as ReactElement<Record<string, unknown>>;
  return [el, ...elements(el.props.children as ReactNode)];
}
beforeEach(() => {
  h.adaptDevice = false;
  h.currentPreview = null;
  h.effects = []; h.updates = []; vi.clearAllMocks(); takeBeatmapEditorIntent();
  h.navigate.mockReturnValue(true);
  h.download.mockResolvedValue({ blob: new Blob(['zip']), filename: '39804.osz', url: rec.osu_url });
  vi.stubGlobal('document', { createElement: () => ({ click: h.click, href: '', download: '', rel: '' }) });
  vi.stubGlobal('URL', { createObjectURL: h.createUrl, revokeObjectURL: h.revokeUrl });
});

describe('推荐谱面的原有操作在不同排版下保持一致', () => {
  it.each(['home', 'legacy'] as const)('%s 推荐人头像和名字用 osu! ID 打开站内主页', (variant) => {
    const tree = BeatmapCard({ rec: { ...rec, owner_osu_id: 12345 } as BeatmapRecommendation, variant });
    const link = elements(tree).find((element) => element.type === 'a' && element.props.href === '/user/12345');
    expect(link).toBeDefined();
    expect(renderToStaticMarkup(link!)).toContain('Player');
    const event = { button: 0, preventDefault: vi.fn() };
    (link!.props.onClick as (event: MouseEvent<HTMLAnchorElement>) => void)(event as unknown as MouseEvent<HTMLAnchorElement>);
    expect(event.preventDefault).toHaveBeenCalledOnce();
    expect(h.navigate).toHaveBeenCalledWith({ view: 'user', viewUserId: 12345 });
    expect(h.togglePreview).not.toHaveBeenCalled();
    expect(h.download).not.toHaveBeenCalled();
  });

  it('推荐人链接保留浏览器修饰键和中键行为', () => {
    const link = elements(BeatmapCard({ rec: { ...rec, owner_osu_id: 12345 } as BeatmapRecommendation, variant: 'home' }))
      .find((element) => element.type === 'a' && element.props.href === '/user/12345');
    expect(link).toBeDefined();
    for (const modifier of [{ ctrlKey: true }, { metaKey: true }, { shiftKey: true }, { altKey: true }, { button: 1 }]) {
      const event = { button: 0, preventDefault: vi.fn(), ...modifier };
      (link!.props.onClick as (event: MouseEvent<HTMLAnchorElement>) => void)(event as unknown as MouseEvent<HTMLAnchorElement>);
      expect(event.preventDefault).not.toHaveBeenCalled();
    }
    expect(h.navigate).not.toHaveBeenCalled();
  });

  it('旧数据缺少有效 osu! ID 时保留推荐人展示，不把站内编号当主页 ID', () => {
    for (const owner_osu_id of [undefined, null, 0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
      const tree = BeatmapCard({ rec: { ...rec, owner_osu_id } as BeatmapRecommendation, variant: 'home' });
      expect(renderToStaticMarkup(tree)).toContain('Player');
      expect(elements(tree).some((element) => typeof element.props.href === 'string' && element.props.href.startsWith('/user/'))).toBe(false);
    }
  });

  it('官网作品卡使用专属 key 试听，只有正在播自己的卡片卸载才停止', () => {
    const own = { ...rec, id: 0, preview_url: '/preview.mp3' };
    const key = 'profile-beatmaps:7:ranked:39804';
    const tree = BeatmapCard({ rec: own, variant: 'profile', previewKey: key });
    const preview = elements(tree).find((element) => element.props['aria-label'] === '试听预览')!;
    (preview.props.onClick as () => void)(); expect(h.togglePreview).toHaveBeenCalledWith(own, key);
    const cleanup = h.effects[0]();
    h.currentPreview = -1; if (cleanup) cleanup(); expect(h.stop).not.toHaveBeenCalled();
    h.currentPreview = key; if (cleanup) cleanup(); expect(h.stop).toHaveBeenCalledOnce();
  });

  it('作品字符串 key 不改变收藏来源，id=0 省略推荐来源，正推荐 id 仍保留', () => {
    const own = elements(BeatmapCard({ rec: { ...rec, id: 0 }, variant: 'profile', previewKey: 'profile-beatmaps:7:ranked:39804' })).find((element) => element.props.targetType === 'beatmap')!;
    expect(own.props.recommendationId).toBeUndefined(); expect(own.props.targetId).toBe('39804');
    const recommendation = elements(BeatmapCard({ rec, variant: 'profile' })).find((element) => element.props.targetType === 'beatmap')!;
    expect(recommendation.props.recommendationId).toBe(1);
  });

  it('推荐输入在电脑上沿用横排，小屏触控设备保留独立纵排', () => {
    // 两步流程：第一步是 URL 输入行（未 pending 时）
    const desktop = AddRecommendationRow({ disabled: false, onAdd: vi.fn() });
    // 最外层 wrapper 是 space-y-2，第一个子节点是 URL 行
    const desktopRow = elements(desktop).find((e) => typeof e.props.className === 'string' && (e.props.className as string) === 'flex gap-2');
    expect(desktopRow).toBeDefined();
    h.adaptDevice = true;
    const touch = AddRecommendationRow({ disabled: false, onAdd: vi.fn() });
    const touchRow = elements(touch).find((e) => typeof e.props.className === 'string' && (e.props.className as string).includes('flex-col'));
    expect(touchRow).toBeDefined();
    const touchInput = elements(touch).find(e => e.type === 'input');
    expect(touchInput?.props.className).toContain('h-11');
  });

  it.each(['legacy', 'home', 'profile'] as const)('%s 提供两个独立图标操作，保留试听和官网入口', (variant) => {
    const html = renderToStaticMarkup(BeatmapCard({ rec, variant }));
    expect(html.includes('beatmap-action-drawer')).toBe(variant === 'legacy');
    if (variant !== 'legacy') expect(html).toContain('beatmap-card-actions');
    expect(html).toContain('下载无视频谱面');
    expect(html).toContain('在编辑器里打开');
    expect(html).toContain('试听预览');
    expect(html).toContain('在 osu! 官网打开');
  });
  it.each(['legacy', 'home', 'profile'] as const)('%s 打开编辑器只交接链接，直接下载才发下载请求', async (variant) => {
    const tree = BeatmapCard({ rec, variant });
    const open = elements(tree).find((e) => e.props['aria-label'] === '在编辑器里打开')!;
    (open.props.onClick as () => void)();
    expect(h.navigate).toHaveBeenCalledWith({ view: 'editor', viewUserId: null });
    expect(getBeatmapEditorIntent()?.url).toBe(rec.osu_url);
    expect(h.download).not.toHaveBeenCalled();
    const download = elements(tree).find((e) => e.props['aria-label'] === '下载无视频谱面')!;
    await (download.props.onClick as () => Promise<void>)();
    expect(h.download).toHaveBeenCalledTimes(1);
    expect(h.record).toHaveBeenCalledWith(rec.osu_url);
    expect(h.click).toHaveBeenCalledTimes(1);
  });
  it.each(['legacy', 'home', 'profile'] as const)('%s 导航未批准时不残留调取请求', (variant) => {
    h.navigate.mockReturnValue(false);
    const open = elements(BeatmapCard({ rec, variant })).find((e) => e.props['aria-label'] === '在编辑器里打开')!;
    (open.props.onClick as () => void)();
    expect(getBeatmapEditorIntent()).toBeNull();
  });
  it('推荐提交失败后保留输入，事件不产生未处理拒绝', async () => {
    // 两步流程：用 state mock 直接模拟 pending 状态，验证「提交失败不抛出到顶层」。
    const react = await import('react');
    const add = vi.fn<[AddRecommendationInput], Promise<void>>().mockRejectedValue(new Error('已推荐'));
    let callCount = 0;
    const spy = vi.spyOn(react, 'useState').mockImplementation(((initial: unknown) => {
      callCount++;
      if (callCount === 1) return [rec.osu_url, () => {}]; // url
      if (callCount === 2) return [false, () => {}]; // busy
      if (callCount === 3) return [{ url: rec.osu_url, setId: 39804, title: null, artist: null, difficulties: null, beatmapId: '' }, () => {}]; // pending
      if (callCount === 4) return ['', () => {}]; // comment
      return [typeof initial === 'function' ? (initial as () => unknown)() : initial, () => {}];
    }) as typeof react.useState);
    const submitBtn = elements(AddRecommendationRow({ disabled: false, onAdd: add }))
      .find((e) => e.props['data-testid'] === 'recommendation-submit');
    expect(submitBtn).toBeDefined();
    // onClick 是 void submit() 包装，同步返回 undefined——不能用 resolves，改为直接等待 add 被调用。
    (submitBtn!.props.onClick as () => void)();
    // 让 submit() 内部的 async 流程跑完：add 被调用、rejected → catch 里静默吞掉
    await new Promise((r) => setTimeout(r, 0));
    expect(add).toHaveBeenCalledWith({ url: rec.osu_url, beatmapId: null, comment: null });
    spy.mockRestore();
  });

  it('profile 双击难度列表项直接以对应难度链接打开编辑器，导航未批准时不残留请求', () => {
    const withDiffs = {
      ...rec,
      difficulties: [
        { id: 1001, version: 'Normal', mode: 'osu', stars: 2.1, bpm: 180, length_seconds: 95 },
        { id: 1002, version: 'Taiko Oni', mode: 'taiko', stars: 5.4, bpm: 180, length_seconds: 95 },
      ],
    } as BeatmapRecommendation;
    const tree = BeatmapCard({ rec: withDiffs, variant: 'profile' });
    const rows = elements(tree).filter(
      (e) => e.type === 'button' && typeof e.props.className === 'string' && (e.props.className as string).includes('profile-diff-row'),
    );
    expect(rows).toHaveLength(2);
    expect(rows[0].props.title).toBe('双击在编辑器里打开此难度');
    (rows[0]!.props.onDoubleClick as () => void)();
    expect(h.navigate).toHaveBeenCalledWith({ view: 'editor', viewUserId: null });
    expect(h.stop).toHaveBeenCalledTimes(1);
    expect(getBeatmapEditorIntent()?.url).toBe('https://osu.ppy.sh/beatmapsets/39804#osu/1001');
    takeBeatmapEditorIntent();

    h.navigate.mockReturnValue(false);
    (rows[0]!.props.onDoubleClick as () => void)();
    expect(getBeatmapEditorIntent()).toBeNull();
  });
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

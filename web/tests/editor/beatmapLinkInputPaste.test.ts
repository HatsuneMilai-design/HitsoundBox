import type { ReactElement, ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { BeatmapLinkInput } from '@/editor/BeatmapLinkInput';
import { parseBeatmapDownloadLink, type BeatmapArchiveDownload } from '@/lib/beatmapDownload';

const h = vi.hoisted(() => ({ cursor: 0, states: [] as unknown[], download: vi.fn(), onImport: vi.fn() }));
vi.mock('react', async (original) => ({ ...await original<typeof import('react')>(),
  useState: (initial: unknown) => {
    const index = h.cursor++;
    if (!(index in h.states)) h.states[index] = typeof initial === 'function' ? (initial as () => unknown)() : initial;
    return [h.states[index], (value: unknown) => { h.states[index] = typeof value === 'function' ? (value as (previous: unknown) => unknown)(h.states[index]) : value; }];
  },
  useRef: (value: unknown) => ({ current: value }), useEffect: () => {},
  useSyncExternalStore: (_subscribe: unknown, get: () => unknown) => get(),
}));
vi.mock('@/lib/beatmapDownload', async (original) => ({ ...await original<typeof import('@/lib/beatmapDownload')>(), downloadBeatmapArchive: h.download }));
vi.mock('@/lib/usePresence', () => ({ usePresence: () => ({ value: null, state: 'entered' }) }));
vi.mock('@/lib/beatmapDownloadHistory', () => ({ readBeatmapDownloadHistory: () => [], recordBeatmapDownloadHistory: () => [], clearBeatmapDownloadHistory: () => {}, removeBeatmapDownloadHistory: () => [] }));

type Element = ReactElement<Record<string, unknown>>;
const url = 'https://osu.ppy.sh/beatmapsets/39804';
function elements(node: ReactNode): Element[] {
  if (Array.isArray(node)) return node.flatMap(elements);
  if (!node || typeof node !== 'object' || !('props' in node)) return [];
  const el = node as Element;
  return [el, ...elements(el.props.children as ReactNode)];
}
function render() {
  h.cursor = 0;
  return elements(BeatmapLinkInput({ ready: true, onImport: h.onImport, onImportBusyChange: () => {} }));
}
async function paste(value: string) {
  const input = render().find((el) => el.type === 'input')!;
  const event = { clipboardData: { getData: () => value }, preventDefault: vi.fn() };
  (input.props.onPaste as (event: typeof event) => void)(event);
  for (let i = 0; i < 12; i++) await Promise.resolve();
  expect(event.preventDefault).toHaveBeenCalledOnce();
  return render();
}
beforeEach(() => {
  h.states = []; h.cursor = 0; h.download.mockReset(); h.onImport.mockReset();
  const target = parseBeatmapDownloadLink(url);
  h.download.mockResolvedValue({ target, url, filename: '39804.osz', blob: new Blob(['archive']) } satisfies BeatmapArchiveDownload);
  h.onImport.mockResolvedValue('loaded');
});

describe('谱面链接粘贴与暂存包归属', () => {
  it.each(['https://example.com/beatmapsets/2', 'https://osu.ppy.sh/beatmapsets/'])('已有就绪包时粘贴无效链接 %s 释放旧包，不能误加载', async (invalid) => {
    expect((await paste(url)).some((el) => el.props['data-testid'] === 'beatmap-link-load')).toBe(true);
    const tree = await paste(invalid);
    expect(tree.find((el) => el.type === 'input')?.props.value).toBe(invalid);
    expect(tree.some((el) => el.props['data-testid'] === 'beatmap-link-load')).toBe(false);
    expect(tree.find((el) => el.props.role === 'alert')?.props.children).toBe('请输入有效的 osu! 谱面链接');
    expect(h.download).toHaveBeenCalledOnce(); expect(h.onImport).not.toHaveBeenCalled();
  });
  it('粘贴等价合法链接保留同一包，不重复下载，加载仍对应该包', async () => {
    await paste(url);
    const tree = await paste('http://www.osu.ppy.sh/s/39804/');
    expect(tree.find((el) => el.type === 'input')?.props.value).toBe(url);
    expect(h.download).toHaveBeenCalledOnce();
    const load = tree.find((el) => el.props['data-testid'] === 'beatmap-link-load')!;
    (load.props.onClick as () => void)();
    for (let i = 0; i < 12; i++) await Promise.resolve();
    expect(h.onImport).toHaveBeenCalledOnce();
    expect((h.onImport.mock.calls[0][0] as File).name).toBe('39804.osz');
  });
});

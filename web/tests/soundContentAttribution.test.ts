import type { MouseEvent, ReactElement, ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import SoundSourceAttribution from '@/components/SoundSourceAttribution';
import SoundReuseSummary from '@/components/SoundReuseSummary';
import type { SoundContentSource } from '@/types';
import { OFFICIAL_STABLE_SOUNDS } from '@/lib/officialStable';

const h = vi.hoisted(() => ({ navigate: vi.fn(() => true), route: vi.fn(() => true), close: vi.fn() }));
vi.mock('@/store', () => ({ useStore: { getState: () => ({ navigateLibrary: h.navigate, setRoute: h.route, closeLibraryDetail: h.close }) } }));
const source: SoundContentSource = { libraryId: 7, libraryName: '鼓组', ownerId: 3, ownerName: 'Alice', ownerOsuId: 456, path: 'drums/hit #/kick.wav' };
function elements(node: ReactNode): ReactElement<Record<string, unknown>>[] {
  if (Array.isArray(node)) return node.flatMap(elements);
  if (!node || typeof node !== 'object' || !('props' in node)) return [];
  const element = node as ReactElement<Record<string, unknown>>;
  return [element, ...elements(element.props.children as ReactNode)];
}
function link(href: string, props: Parameters<typeof SoundSourceAttribution>[0] = { source }) {
  return elements(SoundSourceAttribution(props)).find(element => element.type === 'a' && element.props.href === href)!;
}
function event(extra: Record<string, unknown> = {}) {
  return { button: 0, stopPropagation: vi.fn(), preventDefault: vi.fn(), ...extra };
}
function click(node: ReactElement<Record<string, unknown>>, action: ReturnType<typeof event>) {
  (node.props.onClick as (value: MouseEvent<HTMLAnchorElement>) => void)(action as unknown as MouseEvent<HTMLAnchorElement>);
}
beforeEach(() => { vi.clearAllMocks(); h.navigate.mockReturnValue(true); h.route.mockReturnValue(true); });

describe('音效引用来源', () => {
  it('以站内引用关系显示库主和音效库，文件名不同仍可追溯源文件', () => {
    const markup = renderToStaticMarkup(SoundSourceAttribution({ source, currentLibraryId: 9 }));
    expect(markup).toContain('引用自'); expect(markup).toContain('Alice'); expect(markup).toContain('鼓组');
    expect(markup).toContain('/user/456'); expect(markup).toContain('library=7');
    expect(markup).toContain('drums/hit #/kick.wav'); expect(markup).not.toContain('原作者');
  });
  it('后端未给可见来源、本库引用或非法库编号时不产生来源链接', () => {
    expect(SoundSourceAttribution({})).toBeNull();
    expect(SoundSourceAttribution({ source, currentLibraryId: 7 })).toBeNull();
    for (const libraryId of [0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1]) expect(SoundSourceAttribution({ source: { ...source, libraryId } })).toBeNull();
  });
  it('来源库链接进入真实目录并走现有离开守卫，点击不会选中所在音效行', () => {
    const finished = vi.fn(), action = event();
    click(link('/?library=7&category=drums%2Fhit+%23', { source, onNavigate: finished }), action);
    expect(action.stopPropagation).toHaveBeenCalledOnce(); expect(action.preventDefault).toHaveBeenCalledOnce();
    expect(h.navigate).toHaveBeenCalledWith({ kind: 'community', id: 7 }, { category: 'drums/hit #' });
    expect(h.close).toHaveBeenCalledOnce(); expect(finished).toHaveBeenCalledOnce();
  });
  it('用户取消离开时不提前关闭文件管理或详情弹窗', () => {
    h.navigate.mockReturnValue(false); const finished = vi.fn();
    click(link('/?library=7&category=drums%2Fhit+%23', { source, onNavigate: finished }), event());
    expect(h.close).not.toHaveBeenCalled(); expect(finished).not.toHaveBeenCalled();
  });
  it('库主主页使用osu! ID，缺少该ID时保留署名且不误用站内用户编号', () => {
    click(link('/user/456'), event());
    expect(h.route).toHaveBeenCalledWith({ view: 'user', viewUserId: 456 });
    for (const ownerOsuId of [undefined, 0, -1, 1.5]) {
      const markup = renderToStaticMarkup(SoundSourceAttribution({ source: { ...source, ownerOsuId } }));
      expect(markup).toContain('Alice'); expect(markup).not.toContain('/user/');
    }
  });
  it('修饰键和中键保留浏览器打开新标签行为，且不会触发页面内导航', () => {
    for (const href of ['/user/456', '/?library=7&category=drums%2Fhit+%23']) {
      for (const modifier of [{ ctrlKey: true }, { metaKey: true }, { shiftKey: true }, { altKey: true }, { button: 1 }]) {
        const action = event(modifier); click(link(href), action);
        expect(action.preventDefault).not.toHaveBeenCalled(); expect(action.stopPropagation).toHaveBeenCalledOnce();
      }
    }
    expect(h.navigate).not.toHaveBeenCalled(); expect(h.route).not.toHaveBeenCalled(); expect(h.close).not.toHaveBeenCalled();
  });
  it('官方stable来源定位首页实际目录，不使用数据库的__stable__索引路径', () => {
    const sound = OFFICIAL_STABLE_SOUNDS[0];
    const tree = SoundSourceAttribution({ source: { ...source, isSystem: true, path: `__stable__/${sound.path}` } });
    const anchor = elements(tree).find(element => element.type === 'a' && String(element.props.href).startsWith('/?'))!;
    click(anchor, event()); expect(h.navigate).toHaveBeenCalledWith('official', { category: sound.category });
    expect(anchor.props.href).not.toContain('library=');
  });
});

describe('上传内容复用统计', () => {
  it('全部重复也显示全部复用与零新增，文件仍保留在个人库', () => {
    const markup = renderToStaticMarkup(SoundReuseSummary({ reusedFiles: 5, newFiles: 0 }));
    expect(markup).toContain('复用站内音效 5 个'); expect(markup).toContain('待收录文件 0 个');
    expect(markup).toContain('数量按可查看的音效匹配');
    expect(markup).toContain('保留本库的文件名和目录'); expect(markup).not.toContain('跳过');
  });
  it('旧响应无统计字段时不编造新增数量，并忽略非法统计', () => {
    for (const counts of [{}, { reusedFiles: -1, newFiles: NaN }]) {
      const markup = renderToStaticMarkup(SoundReuseSummary(counts));
      expect(markup).toContain('直接引用站内音效'); expect(markup).not.toContain('待收录文件'); expect(markup).not.toContain('新增内容'); expect(markup).not.toContain('NaN');
    }
  });
});

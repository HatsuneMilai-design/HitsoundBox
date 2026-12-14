import type { ReactElement, ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CommunityLibrary, SoundEntry } from '@/types';
import type { LibraryScope } from '@/store';
import { LibraryBrowseTree } from '@/components/CategoryTree';

const harness = vi.hoisted(() => ({
  renderKey: '',
  cursor: 0,
  states: {} as Record<string, unknown[]>,
  libraries: [] as CommunityLibrary[],
  files: {} as Record<number, SoundEntry[]>,
  scope: 'official' as LibraryScope,
  category: null as string | null,
  setScope: vi.fn(),
  setCategory: vi.fn(),
}));

vi.mock('react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react')>();
  return {
    ...actual,
    useState: (initial: unknown) => {
      const values = harness.states[harness.renderKey] ??= [];
      const index = harness.cursor++;
      if (!(index in values)) values[index] = initial;
      return [values[index], (value: unknown) => {
        values[index] = typeof value === 'function' ? value(values[index]) : value;
      }];
    },
    useSyncExternalStore: (_subscribe: unknown, getSnapshot: () => unknown) => getSnapshot(),
    useMemo: (factory: () => unknown) => factory(),
    useCallback: (callback: unknown) => callback,
    useEffect: () => {},
  };
});
vi.mock('@/store', () => ({
  useStore: (selector: (state: unknown) => unknown) => selector({
    communityLibraries: harness.libraries,
    communityFiles: harness.files,
    libraryScope: harness.scope,
    selectedCategory: harness.category,
    setLibraryScope: harness.setScope,
    setSelectedCategory: harness.setCategory,
    fetchLibraries: () => Promise.resolve(),
    fetchCommunityFiles: () => Promise.resolve(),
  }),
}));

type Element = ReactElement<Record<string, unknown>>;

function elements(node: ReactNode): Element[] {
  if (Array.isArray(node)) return node.flatMap(elements);
  if (!node || typeof node !== 'object' || !('props' in node)) return [];
  const element = node as Element;
  return [element, ...elements(element.props.children as ReactNode)];
}

function component(root: ReactNode, name: string): Element {
  const element = elements(root).find((item) => typeof item.type === 'function' && item.type.name === name);
  expect(element, `rendered ${name}`).toBeDefined();
  return element!;
}

function render(element: Element, key: string): Element {
  harness.renderKey = key;
  harness.cursor = 0;
  return (element.type as (props: Record<string, unknown>) => Element)(element.props);
}

function section(name: 'StableOfficialSection' | 'UserCategorySection'): Element {
  return component(LibraryBrowseTree({ autoLoad: false }), name);
}

function rowOf(element: Element, key: string): Element {
  return render(component(render(element, key), 'NodeRow'), `${key}-row`);
}

function categoryRow(path: string): Element {
  const user = section('UserCategorySection');
  harness.states.user = [true, null];
  const element = elements(render(user, 'user')).find((item) => {
    const node = item.props.node as { path?: string } | undefined;
    return typeof item.type === 'function' && item.type.name === 'TreeRow' && node?.path === path;
  });
  expect(element, `rendered category ${path}`).toBeDefined();
  return element!;
}

function categoryButton(element: Element, key: string): Element {
  const node = element.props.node as { path: string };
  return elements(render(element, key)).find((item) => item.props.title === node.path)!;
}

function press(row: Element, key: string, fromChild = false) {
  const currentTarget = {};
  const event = { key, currentTarget, target: fromChild ? {} : currentTarget, preventDefault: vi.fn() };
  const handler = row.props.onKeyDown as ((input: typeof event) => void) | undefined;
  expect(handler, 'keyboard activation handler').toBeTypeOf('function');
  handler!(event);
  return event;
}

beforeEach(() => {
  harness.states = {};
  harness.scope = 'official';
  harness.category = null;
  harness.setScope.mockReset();
  harness.setCategory.mockReset();
  harness.setScope.mockImplementation((scope: LibraryScope) => { harness.scope = scope; });
  harness.setCategory.mockImplementation((category: string | null) => { harness.category = category; });
  harness.libraries = [{
    id: 1, owner_id: 2, owner_username: 'Lasse', library_name: 'Lasse 音效库',
    cover_image: '', visibility: 'public', tags: '', created_at: '', file_count: 2, is_system: 0,
  }];
  harness.files = { 1: ['claps', 'hits/normal'].map((category): SoundEntry => ({
    name: 'clap.wav', path: `${category}/clap.wav`, category, format: 'wav', size: 1, duration: null,
  })) };
});

describe('首页音效目录键盘等价操作', () => {
  it.each([
    ['StableOfficialSection', 'official', 'Enter'],
    ['StableOfficialSection', 'official', ' '],
    ['UserCategorySection', 'user', 'Enter'],
    ['UserCategorySection', 'user', ' '],
  ] as const)('%s（%s）按 %s 可以展开和收起', (name, key, activation) => {
    const element = section(name);
    let row = rowOf(element, key);
    expect(row.props.role).toBe('button');
    expect(row.props.tabIndex).toBe(0);
    expect(row.props['aria-expanded']).toBe(false);
    expect(press(row, activation).preventDefault).toHaveBeenCalledOnce();
    row = rowOf(element, key);
    expect(row.props['aria-expanded']).toBe(true);
    press(row, activation);
    expect(rowOf(element, key).props['aria-expanded']).toBe(false);
    expect(harness.setScope).not.toHaveBeenCalled();
    expect(harness.setCategory).not.toHaveBeenCalled();
  });

  it.each(['Enter', ' '])('叶子目录按 %s 选择所属用户，再次激活取消选择', (activation) => {
    const element = categoryRow('claps');
    let row = categoryButton(element, 'leaf');
    expect(row.props.role).toBe('button');
    expect(row.props.tabIndex).toBe(0);
    expect(press(row, activation).preventDefault).toHaveBeenCalledOnce();
    expect(harness.setScope).toHaveBeenLastCalledWith({ kind: 'user', id: 2 });
    expect(harness.setCategory).toHaveBeenLastCalledWith('claps');
    row = categoryButton(element, 'leaf');
    press(row, activation);
    expect(harness.setCategory).toHaveBeenLastCalledWith(null);
  });

  it('父目录的键盘操作只展开，不改变试听列表，普通键保持原行为', () => {
    const element = categoryRow('hits');
    let row = categoryButton(element, 'parent');
    expect(press(row, 'ArrowDown').preventDefault).not.toHaveBeenCalled();
    expect(row.props['aria-expanded']).toBe(false);
    press(row, 'Enter');
    row = categoryButton(element, 'parent');
    expect(row.props['aria-expanded']).toBe(true);
    expect(harness.setScope).not.toHaveBeenCalled();
    expect(harness.setCategory).not.toHaveBeenCalled();
  });

  it.each(['NodeRow', 'TreeRow'])('%s 的展开子按钮不会经冒泡重复激活整行', (name) => {
    const element = name === 'NodeRow' ? section('StableOfficialSection') : categoryRow('hits');
    const row = name === 'NodeRow' ? rowOf(element, 'official') : categoryButton(element, 'parent');
    expect(press(row, 'Enter', true).preventDefault).not.toHaveBeenCalled();
    const button = elements(row).find((item) => item.type === 'button')!;
    const event = { stopPropagation: vi.fn() };
    (button.props.onClick as (input: typeof event) => void)(event);
    expect(event.stopPropagation).toHaveBeenCalledOnce();
    const rerendered = name === 'NodeRow' ? rowOf(element, 'official') : categoryButton(element, 'parent');
    expect(rerendered.props['aria-expanded']).toBe(true);
  });
});

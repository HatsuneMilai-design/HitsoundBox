import { Children, isValidElement, type ReactElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, it, vi } from 'vitest';
import { CloudHistory } from '@/editor/CloudHistory';
import type { CloudApi } from '@/editor/cloud/cloudApi';

vi.mock('react-dom', () => ({ createPortal: (children: ReactNode) => children }));

// Retain state between server renders without mounting a DOM.
const hooks = vi.hoisted(() => ({ values: [] as unknown[], index: 0 }));
vi.mock('react', async original => ({
  ...await original<typeof import('react')>(),
  useState(initial: unknown) {
    const i = hooks.index++;
    if (!(i in hooks.values)) hooks.values[i] = typeof initial === 'function' ? initial() : initial;
    return [hooks.values[i], (next: unknown) => {
      hooks.values[i] = typeof next === 'function' ? next(hooks.values[i]) : next;
    }];
  },
}));

type NodeProps = {
  children?: ReactNode;
  'data-testid'?: string;
  role?: string;
  onClick?: () => void;
  onKeyDown?: (event: { key: string; target: ReactElement; currentTarget: ReactElement; preventDefault: () => void }) => void;
  onToggleExpand?: unknown;
};

function elements(tree: ReactNode): ReactElement<NodeProps>[] {
  return Children.toArray(tree).flatMap(child =>
    isValidElement<NodeProps>(child) ? [child, ...elements(child.props.children)] : []);
}

afterEach(() => { vi.unstubAllGlobals(); });

it.each(['Enter', ' '])('only the focused card consumes %j', key => {
  vi.stubGlobal('document', { body: {} });
  const api = { listSaves: vi.fn(async () => ({ saves: [] })) } as unknown as CloudApi;
  const meta = { title: 'map', artist: '', creator: '', version: '', difficultyCount: 1, fileCount: 1 };
  const props = {
    api, userId: 1, busy: false, error: null,
    files: { saves: [{ id: 's', fileKey: 'f', name: 'map', createdAt: 1, size: 1, meta }], usedBytes: 1, capBytes: 2 },
    onOpen: vi.fn(), onDelete: vi.fn(), onDeleteFile: vi.fn(), onRefresh: vi.fn(), onLoadMore: vi.fn(),
  };
  hooks.values = [];
  function render() {
    hooks.index = 0;
    let nodes: ReactElement<NodeProps>[] = [];
    const Probe = () => {
      nodes = elements(CloudHistory(props));
      const item = nodes.find(el => el.props.onToggleExpand);
      if (item) {
        const Card = item.type as (props: NodeProps) => ReactNode;
        nodes = elements(Card(item.props));
      }
      return null;
    };
    renderToStaticMarkup(<Probe />);
    return nodes;
  }

  render().find(el => el.props['data-testid'] === 'cloud-history-trigger')!.props.onClick!();
  const file = render().find(el => el.props['data-testid'] === 'cloud-history-file')!;
  const card = elements(file).find(el => el.props.role === 'button')!;
  const buttons = elements(card).filter(el => el.type === 'button');
  expect(buttons).toHaveLength(2);
  const expanded = () => render().some(el => el.props['data-testid'] === 'cloud-history-version-list');
  expect(expanded()).toBe(false);
  for (const target of [...buttons, card]) {
    const preventDefault = vi.fn();
    card.props.onKeyDown!({ key, target, currentTarget: card, preventDefault });
    expect(preventDefault).toHaveBeenCalledTimes(target === card ? 1 : 0);
    expect(expanded()).toBe(target === card);
  }
});

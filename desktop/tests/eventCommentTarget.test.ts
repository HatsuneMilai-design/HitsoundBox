import { isValidElement, type ReactNode } from 'react';
import { expect, it, vi } from 'vitest';
import EventCommentsSection from '../src/components/events/EventCommentsSection';
import { postEventCommentApi } from '../src/lib/eventPostsApi';

const state = vi.hoisted(() => ({ values: [] as unknown[], index: 0 }));
vi.mock('react', async original => ({
  ...await original<typeof import('react')>(),
  useMemo: (fn: () => unknown) => fn(),
  useState: (initial: unknown) => [state.index < state.values.length ? state.values[state.index++] : initial, vi.fn()],
}));
vi.mock('@/store', () => ({ useStore: () => ({ id: 3 }) }));
vi.mock('@/lib/eventPostsApi', async original => ({ ...await original<typeof import('../src/lib/eventPostsApi')>(), postEventCommentApi: vi.fn(), deleteEventCommentApi: vi.fn() }));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

function sendButton(node: ReactNode): (() => void) | undefined {
  if (Array.isArray(node)) return node.map(sendButton).find(Boolean);
  if (!isValidElement<{ className?: string; onClick?: () => void; children?: ReactNode }>(node)) return;
  if (node.type === 'button' && node.props.className === 'mq-btn mq-btn-primary') return node.props.onClick;
  return sendButton(node.props.children);
}

it('submits the selected reply ID so the server can notify its author', () => {
  const reply = { postId: 'post', id: 'selected', parentId: 'root', body: 'reply', createdAt: 1e20,
    author: { osuId: 2, username: 'author', avatar: '' }, canDelete: false };
  state.values = ['message',reply,false,null];
  state.index = 0;
  const tree = EventCommentsSection({ postId: 'post', comments: [reply], onChanged: vi.fn() });
  sendButton(tree)!();
  expect(postEventCommentApi).toHaveBeenCalledWith('post', { body: 'message', parentId: 'selected' });
});

import { expect, it, vi } from 'vitest';
import ModQueuePage from '../src/pages/ModQueuePage';
import { resetApiSession } from '../src/lib/api';
const state = vi.hoisted(() => ({user: null as { id: number; role: string; status?: string } | null}));
vi.mock('@/store', () => ({useStore: (select: (s: typeof state) => unknown) => select(state)}));

it('never reuses the private queue view across guest, account, role or a renewed session', () => {
  const keys = [ModQueuePage().key];
  state.user = { id: 1, role: 'user' }; keys.push(ModQueuePage().key);
  state.user = { id: 2, role: 'user' }; keys.push(ModQueuePage().key);
  state.user = { id: 2, role: 'admin' }; keys.push(ModQueuePage().key);
  state.user = { id: 2, role: 'admin', status: 'suspended' }; keys.push(ModQueuePage().key);
  resetApiSession(); keys.push(ModQueuePage().key);
  expect(new Set(keys).size).toBe(keys.length);
});

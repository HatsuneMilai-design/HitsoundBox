import { expect, it, vi } from 'vitest';
import { createWorkshopLeaveGuard } from '@/workshop/leaveGuard';
import { requestLeave, setLeaveGuard } from '@/lib/leaveGuard';

for (const canCache of [false, true]) {
  it.each(['confirm', 'deny', 'cancel', 'supersede'])('intercepts until %s (cache=' + canCache + ')', async mode => {
    const proceed = vi.fn();
    const answer = Promise.withResolvers<boolean>();
    const { guard, cancel } = createWorkshopLeaveGuard({
      canCache, getWriter: () => ({ dirty: true, flush: vi.fn() }),
      stopActiveWork: vi.fn(), flushUntilClean: async () => { throw Error('disk full'); },
      confirmLeaveWithoutCache: () => answer.promise,
    });
    const remove = setLeaveGuard(guard);
    try {
      expect(requestLeave(proceed)).toBe(false);
      await Promise.resolve();
      expect(proceed).not.toHaveBeenCalled();
      if (mode === 'cancel') cancel();
      if (mode === 'supersede') guard(vi.fn());
      answer.resolve(mode !== 'deny');
      await answer.promise;
      await Promise.resolve();
      expect(proceed).toHaveBeenCalledTimes(mode === 'confirm' ? 1 : 0);
    } finally { remove(); }
  });
}

it('ignores confirmation after a route change before workshop cleanup', async () => {
  let view = 'workshop';
  const answer = Promise.withResolvers<boolean>();
  const { guard } = createWorkshopLeaveGuard({
    canCache: false, getWriter: () => null, stopActiveWork: vi.fn(), flushUntilClean: vi.fn(),
    isActive: () => view === 'workshop', confirmLeaveWithoutCache: () => answer.promise,
  });
  const proceed = vi.fn();
  expect(guard(proceed)).toBe(true);
  view = 'profile';
  answer.resolve(true);
  await answer.promise;
  expect(proceed).not.toHaveBeenCalled();
});

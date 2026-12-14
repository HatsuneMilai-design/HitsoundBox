import { afterEach, describe, expect, it, vi } from 'vitest';
import { requestLeave, setLeaveGuard } from '@/lib/leaveGuard';
import { createWorkshopLeaveGuard, type WorkshopDraftFlusher } from '@/workshop/leaveGuard';

const deferred = <T,>() => {
  let resolve!: (v: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
};

let release: (() => void) | null = null;
afterEach(() => {
  release?.();
  release = null;
});

describe('Workshop 离开守卫（createWorkshopLeaveGuard）', () => {
  it('无本地缓存时点取消拦下离开，点确定仅调用一次 proceed 且放行', () => {
    const stopActiveWork = vi.fn();
    let confirmResult = false;
    const { guard } = createWorkshopLeaveGuard({
      canCache: false,
      getWriter: () => null,
      flushUntilClean: vi.fn(async () => {}),
      stopActiveWork,
      confirmLeaveWithoutCache: () => confirmResult,
    });
    release = setLeaveGuard(guard);

    const proceedCancel = vi.fn();
    expect(requestLeave(proceedCancel)).toBe(false);
    expect(proceedCancel).not.toHaveBeenCalled();

    confirmResult = true;
    const proceedOk = vi.fn();
    expect(requestLeave(proceedOk)).toBe(true);
    expect(proceedOk).toHaveBeenCalledTimes(1);
    expect(stopActiveWork).toHaveBeenCalledTimes(2);
  });

  it('有缓存且无脏数据时立即放行，仅调用一次 proceed（不写入重复历史）', () => {
    const writer: WorkshopDraftFlusher = { dirty: false, flush: vi.fn(async () => {}) };
    const { guard } = createWorkshopLeaveGuard({
      canCache: true,
      getWriter: () => writer,
      flushUntilClean: vi.fn(async () => {}),
      stopActiveWork: vi.fn(),
      confirmLeaveWithoutCache: vi.fn(() => false),
    });
    release = setLeaveGuard(guard);

    const proceed = vi.fn();
    expect(requestLeave(proceed)).toBe(true);
    expect(proceed).toHaveBeenCalledTimes(1);
  });

  it('有未刷盘草稿时先拦下导航，等待 flushUntilClean 完成后再离开；卸载取消则不误跳', async () => {
    const firstFlush = deferred<void>();
    const flushUntilClean = vi.fn(() => firstFlush.promise);
    const writer: WorkshopDraftFlusher = { dirty: true, flush: vi.fn(async () => {}) };
    const { guard, cancel } = createWorkshopLeaveGuard({
      canCache: true,
      getWriter: () => writer,
      flushUntilClean,
      stopActiveWork: vi.fn(),
      confirmLeaveWithoutCache: vi.fn(() => false),
    });
    release = setLeaveGuard(guard);

    const proceed = vi.fn();
    expect(requestLeave(proceed)).toBe(false);
    expect(proceed).not.toHaveBeenCalled();
    expect(flushUntilClean).toHaveBeenCalledTimes(1);

    firstFlush.resolve();
    await Promise.resolve();
    await Promise.resolve();
    expect(proceed).toHaveBeenCalledTimes(1);

    // 卸载取消后，滞后完成的 flush 不得触发 proceed
    const lateFlush = deferred<void>();
    flushUntilClean.mockReturnValueOnce(lateFlush.promise);
    const lateProceed = vi.fn();
    expect(requestLeave(lateProceed)).toBe(false);
    cancel();
    lateFlush.resolve();
    await Promise.resolve();
    await Promise.resolve();
    expect(lateProceed).not.toHaveBeenCalled();
  });

  it('flush 失败时回退确认框：点确定继续离开，点取消留在工坊', async () => {
    const confirm = vi.fn(() => true);
    const writer: WorkshopDraftFlusher = { dirty: true, flush: vi.fn(async () => {}) };
    const { guard } = createWorkshopLeaveGuard({
      canCache: true,
      getWriter: () => writer,
      flushUntilClean: vi.fn(async () => {
        throw new Error('idb quota');
      }),
      stopActiveWork: vi.fn(),
      confirmLeaveWithoutCache: confirm,
    });
    release = setLeaveGuard(guard);

    const proceedOk = vi.fn();
    expect(requestLeave(proceedOk)).toBe(false);
    await new Promise((r) => setTimeout(r, 0));
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(proceedOk).toHaveBeenCalledTimes(1);

    confirm.mockReturnValueOnce(false);
    const proceedCancel = vi.fn();
    expect(requestLeave(proceedCancel)).toBe(false);
    await new Promise((r) => setTimeout(r, 0));
    expect(proceedCancel).not.toHaveBeenCalled();
  });
});

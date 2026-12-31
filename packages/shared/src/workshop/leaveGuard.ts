import type { LeaveGuard } from '../lib/leaveGuard';

export interface WorkshopDraftFlusher {
  readonly dirty: boolean;
  flush(): Promise<void>;
}

export interface WorkshopLeaveGuardOptions {
  canCache: boolean;
  isActive?: () => boolean;
  getWriter: () => WorkshopDraftFlusher | null;
  flushUntilClean: (writer: WorkshopDraftFlusher) => Promise<void>;
  stopActiveWork: () => void;
  confirmLeaveWithoutCache: () => boolean | Promise<boolean>;
}

/**
 * 工坊离开守卫（与 lib/leaveGuard 约定一致：返回 true = 拦下导航，false = 立即放行）。
 * 返回 cancel 供卸载时作废未完成的异步 flush 回调。
 */
export function createWorkshopLeaveGuard(options: WorkshopLeaveGuardOptions): {
  guard: LeaveGuard;
  cancel: () => void;
} {
  let request = 0;
  const guard: LeaveGuard = (proceed) => {
    const current = ++request;
    const isCurrent = () => current === request && (options.isActive?.() ?? true);
    options.stopActiveWork();
    const confirmLeave = () => {
      const answer = options.confirmLeaveWithoutCache();
      if (typeof answer === 'boolean') return !answer;
      void answer.then((confirmed) => {
        if (confirmed && isCurrent()) proceed();
      }, () => { /* Stay on this page on rejection. */ });
      return true;
    };
    if (!options.canCache) return confirmLeave();
    const drafts = options.getWriter();
    if (!drafts?.dirty) return false;
    void options.flushUntilClean(drafts).then(
      () => {
        if (isCurrent()) proceed();
      },
      () => {
        if (isCurrent() && !confirmLeave()) proceed();
      },
    );
    return true;
  };
  return {
    guard,
    cancel: () => {
      request++;
    },
  };
}

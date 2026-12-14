/** Screen Orientation 的 lock 尚未收录于所有版本的 lib.dom。 */
export interface ScreenOrientationLockLike {
  lock?: (orientation: 'landscape') => Promise<void>;
  unlock?: () => void;
}

export type LandscapeLockResult = { status: 'locked' | 'unsupported' | 'failed' | 'cancelled' };

export interface FullscreenOrientationController {
  /** 仅在用户点击全屏并成功进入整页原生全屏之后调用。 */
  lockLandscape(): Promise<LandscapeLockResult>;
  /** 退出全屏前可显式调用；浏览器自行退出时监听也会自动释放。 */
  release(): void;
  /** 编辑器卸载时解绑并释放本控制器持有的方向锁。 */
  dispose(): void;
}

interface LockAttempt {
  cancelled: boolean;
  promise: Promise<LandscapeLockResult>;
}

// 方向锁属于屏幕而不是请求。旧异步请求／旧编辑器的清理不能解锁后来的请求。
const owners = new WeakMap<ScreenOrientationLockLike, LockAttempt>();

/**
 * 自动横屏只是已成功全屏的增强功能；不支持或拒绝不会退出全屏。
 * 返回 unsupported／failed 时调用方可提示手动横屏，不把成功全屏伪装为横屏成功。
 */
export function createFullscreenOrientationController(
  doc: Document,
  orientation?: ScreenOrientationLockLike,
): FullscreenOrientationController {
  let disposed = false;
  let active: LockAttempt | null = null;

  const release = () => {
    const attempt = active;
    active = null;
    if (!attempt) return;
    attempt.cancelled = true;
    if (!orientation || owners.get(orientation) !== attempt) return;
    owners.delete(orientation);
    try {
      orientation.unlock?.();
    } catch {
      // 文档正在离开／隐藏时浏览器可能拒绝 unlock，不能阻止卸载或退出全屏。
    }
  };

  const onFullscreenChange = () => {
    if (doc.fullscreenElement !== doc.documentElement) release();
  };
  doc.addEventListener('fullscreenchange', onFullscreenChange);

  const lockLandscape = (): Promise<LandscapeLockResult> => {
    if (disposed || doc.fullscreenElement !== doc.documentElement) {
      return Promise.resolve({ status: 'cancelled' });
    }
    if (typeof orientation?.lock !== 'function' || typeof orientation?.unlock !== 'function') {
      return Promise.resolve({ status: 'unsupported' });
    }
    if (active && owners.get(orientation) === active) return active.promise;
    // 若其他控制器已发起更新的请求，release 不会调用全局 unlock。
    release();
    const attempt: LockAttempt = {
      cancelled: false,
      promise: Promise.resolve({ status: 'cancelled' }),
    };
    active = attempt;
    owners.set(orientation, attempt);

    attempt.promise = (async (): Promise<LandscapeLockResult> => {
      try {
        await orientation.lock!('landscape');
      } catch (error) {
        const cancelled = attempt.cancelled || disposed || active !== attempt
          || owners.get(orientation) !== attempt || doc.fullscreenElement !== doc.documentElement;
        if (active === attempt) active = null;
        if (owners.get(orientation) === attempt) owners.delete(orientation);
        if (cancelled) return { status: 'cancelled' };
        return { status: (error as { name?: string } | null)?.name === 'NotSupportedError' ? 'unsupported' : 'failed' };
      }
      if (attempt.cancelled || disposed || active !== attempt || owners.get(orientation) !== attempt) {
        return { status: 'cancelled' };
      }
      if (doc.fullscreenElement !== doc.documentElement) {
        release();
        return { status: 'cancelled' };
      }
      return { status: 'locked' };
    })();
    return attempt.promise;
  };

  return {
    lockLandscape,
    release,
    dispose() {
      if (disposed) return;
      disposed = true;
      doc.removeEventListener('fullscreenchange', onFullscreenChange);
      release();
    },
  };
}

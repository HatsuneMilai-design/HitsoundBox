// 高频值的小型外部 store（2026-10-08 性能整改）：播放头时间等每帧变化的值不进编辑器根组件
// state——根组件 setState 会整树重渲染（音效库列表 2442 条时一次 130ms+）。只有用
// useSyncExternalStore 订阅它的小组件随之重渲染。

export interface ValueStore<T> {
  get(): T;
  /** 同值（Object.is）不通知。 */
  set(value: T): void;
  subscribe(listener: () => void): () => void;
}

export function createValueStore<T>(initial: T): ValueStore<T> {
  let value = initial;
  const listeners = new Set<() => void>();
  return {
    get: () => value,
    set(next) {
      if (Object.is(next, value)) return;
      value = next;
      for (const l of listeners) l();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

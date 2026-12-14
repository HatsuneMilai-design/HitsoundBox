// core/valueStore（2026-10-08 性能整改）：播放头时间等高频值的小型外部 store——只有订阅它的
// 小组件（底部时间标签）随之重渲染，编辑器根组件不再每 33ms 整树重渲染。

import { describe, expect, it } from 'vitest';
import { createValueStore } from '@/editor/core/valueStore';

describe('createValueStore', () => {
  it('get 初值；set 更新并通知订阅方', () => {
    const store = createValueStore(0);
    expect(store.get()).toBe(0);
    const seen: number[] = [];
    store.subscribe(() => seen.push(store.get()));
    store.set(1250);
    store.set(2500);
    expect(seen).toEqual([1250, 2500]);
    expect(store.get()).toBe(2500);
  });

  it('同值不通知（避免无谓重渲染）', () => {
    const store = createValueStore(100);
    let n = 0;
    store.subscribe(() => n++);
    store.set(100);
    expect(n).toBe(0);
  });

  it('取消订阅后不再通知', () => {
    const store = createValueStore(0);
    let n = 0;
    const off = store.subscribe(() => n++);
    store.set(1);
    off();
    store.set(2);
    expect(n).toBe(1);
  });
});

import { describe, expect, it } from 'vitest';
import { createLatestRequest } from '@/lib/latestRequest';

const deferred = <T,>() => {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
};

describe('createLatestRequest：只认最后一次', () => {
  it('旧请求晚回来不算数，新请求算数；新请求开始时中止旧请求', async () => {
    const r = createLatestRequest();
    const a = deferred<string>();
    const b = deferred<string>();
    let signalA: AbortSignal | null = null;
    const pa = r.run((s) => { signalA = s; return a.promise; });
    const pb = r.run(() => b.promise);
    expect(signalA!.aborted).toBe(true);
    b.resolve('new');
    a.resolve('old');
    expect(await pb).toEqual({ current: true, value: 'new' });
    expect(await pa).toEqual({ current: false });
  });

  it('pending：只看最新一次，旧请求结束不会提前关掉', async () => {
    const r = createLatestRequest();
    const a = deferred<string>();
    const b = deferred<string>();
    const pa = r.run(() => a.promise);
    const pb = r.run(() => b.promise);
    a.resolve('old');
    await pa;
    expect(r.pending).toBe(true);
    b.resolve('new');
    await pb;
    expect(r.pending).toBe(false);
  });

  it('cancel 后进行中的结果不算数；过期请求的报错也不抛', async () => {
    const r = createLatestRequest();
    const a = deferred<string>();
    const pa = r.run(() => a.promise);
    r.cancel();
    expect(r.pending).toBe(false);
    a.reject(new Error('aborted'));
    expect(await pa).toEqual({ current: false });
  });

  it('最新请求的真实错误照常抛出', async () => {
    const r = createLatestRequest();
    await expect(r.run(() => Promise.reject(new Error('boom')))).rejects.toThrow('boom');
    expect(r.pending).toBe(false);
  });
});

// 「只认最后一次」请求（2026-10-11 交互审查）：连续发起的请求里只让最新那次的结果生效。
// 新请求开始 / 主动取消时，中止上一次（AbortSignal）；上一次即使晚回来也被判为过期、不写回界面。
// 用于首页全站搜索、后台用户搜索等「输入一变就重查」的场景。

export type LatestResult<T> = { current: true; value: T } | { current: false };

export interface LatestRequest {
  /** 开始新请求：中止上一次；返回结果时标明是否仍是最新一次（过期的抛错也收敛为 current:false）。 */
  run<T>(work: (signal: AbortSignal) => Promise<T>): Promise<LatestResult<T>>;
  /** 作废进行中的请求（如清空输入、离开页面）。 */
  cancel(): void;
  /** 是否有仍算数的请求在进行。 */
  readonly pending: boolean;
}

export function createLatestRequest(): LatestRequest {
  let seq = 0;
  let controller: AbortController | null = null;
  let pending = false;
  return {
    async run<T>(work: (signal: AbortSignal) => Promise<T>): Promise<LatestResult<T>> {
      controller?.abort();
      const mine = ++seq;
      const own = new AbortController();
      controller = own;
      pending = true;
      try {
        const value = await work(own.signal);
        if (mine !== seq) return { current: false };
        return { current: true, value };
      } catch (err) {
        if (mine !== seq || own.signal.aborted) return { current: false };
        throw err;
      } finally {
        if (mine === seq) {
          pending = false;
          controller = null;
        }
      }
    },
    cancel() {
      seq++;
      controller?.abort();
      controller = null;
      pending = false;
    },
    get pending() {
      return pending;
    },
  };
}

import type { Env } from './env';
import { rawSharedSoundBucket } from './sharedSoundStorage';

/** 同 isolate 的多个请求复用状态，D1 与 R2 绑定不同的环境互不共享。 */
export class MaintenanceState<T> {
  private readonly environments = new WeakMap<D1Database, WeakMap<R2Bucket, T>>();
  constructor(private readonly create: () => T) {}
  get(env: Env): T {
    let buckets = this.environments.get(env.DB);
    if (!buckets) this.environments.set(env.DB, buckets = new WeakMap());
    const bucket=rawSharedSoundBucket(env.SOUNDS);
    let state = buckets.get(bucket);
    if (!state) buckets.set(bucket, state = this.create());
    return state;
  }
}

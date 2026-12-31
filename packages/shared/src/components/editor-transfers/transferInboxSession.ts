import type { EditorTransfer, TransferApi } from '../../editor/cloud/transferApi';

export interface TransferInboxSnapshot {
  items: EditorTransfer[];
  loading: boolean;
  error: string | null;
  busyId: string | null;
  revision: number;
}

export function availableTransfers(items: EditorTransfer[], now: number): EditorTransfer[] {
  return items.filter((item) => item.expiresAt > now);
}

export function nextUnseenTransfer(items: EditorTransfer[], shown: ReadonlySet<string>, now: number): EditorTransfer | null {
  return availableTransfers(items, now)
    .filter((item) => item.status === 'pending' && !shown.has(item.id))
    .sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id))[0] ?? null;
}

/** 登录会话内的收件状态；stop/start 保留在途请求，StrictMode 不会并行启动两条轮询链。 */
export class TransferInboxSession {
  private readonly api: Pick<TransferApi, 'list' | 'reject'>;
  private readonly now: () => number;
  private snapshot: TransferInboxSnapshot = { items: [], loading: false, error: null, busyId: null, revision: 0 };
  private listeners = new Set<() => void>();
  private shown = new Set<string>();
  private rejected = new Set<string>();
  private active = false;
  private generation = 0;
  private inFlight: Promise<void> | null = null;
  private abort: AbortController | null = null;
  private refreshQueued = false;

  constructor(api: Pick<TransferApi, 'list' | 'reject'>, now = Date.now) {
    this.api = api;
    this.now = now;
  }

  getSnapshot = (): TransferInboxSnapshot => this.snapshot;
  subscribe = (notify: () => void): (() => void) => {
    this.listeners.add(notify);
    return () => { this.listeners.delete(notify); };
  };

  private publish(patch: Partial<TransferInboxSnapshot>): void {
    this.snapshot = { ...this.snapshot, ...patch, revision: this.snapshot.revision + 1 };
    this.listeners.forEach((notify) => notify());
  }

  start(): void {
    this.active = true;
  }

  stop(): void {
    this.active = false;
    this.generation++;
    this.refreshQueued = false;
    this.abort?.abort();
  }

  refresh(): Promise<void> {
    if (!this.active) return Promise.resolve();
    if (this.inFlight) {
      this.refreshQueued = true;
      return this.inFlight;
    }
    const generation = this.generation;
    const abort = new AbortController();
    this.abort = abort;
    this.publish({ loading: true, error: null, items: availableTransfers(this.snapshot.items, this.now()) });
    const request = this.api.list(abort.signal)
      .then((items) => {
        if (!this.active || generation !== this.generation || abort.signal.aborted) return;
        this.publish({ items: availableTransfers(items, this.now()).filter((item) => !this.rejected.has(item.id)), error: null });
      })
      .catch((error: unknown) => {
        if (!this.active || generation !== this.generation || abort.signal.aborted) return;
        this.publish({ error: error instanceof Error ? error.message : '暂时无法检查收到的地图，请重试' });
      })
      .finally(() => {
        this.inFlight = null;
        this.abort = null;
        if (this.active) this.publish({ loading: false });
        if (this.active && this.refreshQueued) {
          this.refreshQueued = false;
          void this.refresh();
        }
      });
    this.inFlight = request;
    return request;
  }

  nextPopup(): EditorTransfer | null {
    return nextUnseenTransfer(this.snapshot.items, this.shown, this.now());
  }

  expire(): void {
    const items = availableTransfers(this.snapshot.items, this.now());
    if (items.length !== this.snapshot.items.length) this.publish({ items });
  }

  markShown(id: string): void {
    if (this.shown.has(id)) return;
    this.shown.add(id);
    this.publish({ error: null });
  }

  dismissCurrent(): void {
    const current = this.nextPopup();
    if (current) this.markShown(current.id);
  }

  markAllShown(): void {
    this.snapshot.items.forEach((item) => this.shown.add(item.id));
    this.publish({ error: null });
  }

  async reject(id: string): Promise<boolean> {
    if (!this.active || this.snapshot.busyId !== null) return false;
    const generation = this.generation;
    this.publish({ busyId: id, error: null });
    try {
      await this.api.reject(id);
      if (!this.active || generation !== this.generation) return false;
      this.shown.add(id);
      this.rejected.add(id);
      this.publish({ items: this.snapshot.items.filter((item) => item.id !== id), busyId: null });
      return true;
    } catch (error: unknown) {
      if (!this.active || generation !== this.generation) return false;
      this.publish({ busyId: null, error: error instanceof Error ? error.message : '拒收失败，请重试' });
      return false;
    }
  }
}

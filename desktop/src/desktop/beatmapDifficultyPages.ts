import type { DifficultyPageResponse, LocalBeatmapDifficulty } from './tauriApi';

export const DIFFICULTY_PAGE_SIZE = 16;
const pageStart = (row: number) => Math.floor(row / DIFFICULTY_PAGE_SIZE) * DIFFICULTY_PAGE_SIZE;
type Page = { rows: LocalBeatmapDifficulty[] } | { error: string };

/** Owned by one expanded group and one immutable filter/folder/revision. */
export class BeatmapDifficultyPages {
  private readonly pages = new Map<number, Page>();
  private readonly pending = new Set<number>();
  private wanted = new Set<number>();
  private readonly listeners = new Set<() => void>();
  private serial = 0;

  private readonly count: number;
  private readonly revision: number;
  private readonly fetch: (offset: number) => Promise<DifficultyPageResponse>;
  private readonly stale: (manual: boolean) => void;
  constructor(count: number, revision: number, fetch: (offset: number) => Promise<DifficultyPageResponse>, stale: (manual: boolean) => void) {
    this.count = count; this.revision = revision; this.fetch = fetch; this.stale = stale;
  }

  snapshot = () => this.serial;
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };

  watch(indices: readonly number[]) {
    this.wanted = new Set(indices.filter(i => i >= 0 && i < this.count).map(pageStart));
    for (const offset of this.wanted) {
      const existing = this.pages.get(offset);
      if (existing) { this.pages.delete(offset); this.pages.set(offset, existing); }
    }
    this.pump();
  }

  row(index: number) {
    const page = this.pages.get(pageStart(index));
    return page && 'rows' in page ? page.rows[index % DIFFICULTY_PAGE_SIZE] : undefined;
  }

  error(index: number) {
    const page = this.pages.get(pageStart(index));
    return page && 'error' in page ? page.error : undefined;
  }

  retry(index: number) {
    if (this.error(index) === 'stale_catalog') this.stale(true);
    this.pages.delete(pageStart(index));
    this.notify();
    this.pump();
  }

  private notify() {
    this.serial++;
    this.listeners.forEach(listener => listener());
  }

  private pump() {
    // Scrolling past a slow request only queues the latest visible pages.
    for (const offset of this.wanted) {
      if (this.pending.size >= 2) break;
      if (this.pending.has(offset) || this.pages.has(offset)) continue;
      this.pending.add(offset);
      void this.fetch(offset).then(page => {
        if (page.error) throw Error(page.error);
        if (page.revision !== this.revision || page.totalDiffs !== this.count) throw Error('stale_catalog');
        if (page.offset !== offset || page.difficulties.length !== Math.min(DIFFICULTY_PAGE_SIZE, this.count - offset)) throw Error('难度分页数据不完整');
        this.pages.set(offset, { rows: page.difficulties });
      }).catch((error: unknown) => {
        const message = error instanceof Error ? error.message : String(error);
        this.pages.set(offset, { error: message });
        if (message === 'stale_catalog' && this.wanted.has(offset)) this.stale(false);
      }).finally(() => {
        this.pending.delete(offset);
        for (const key of this.pages.keys()) {
          if (this.pages.size <= 8) break;
          if (!this.wanted.has(key)) this.pages.delete(key);
        }
        this.notify();
        this.pump();
      });
    }
  }
}

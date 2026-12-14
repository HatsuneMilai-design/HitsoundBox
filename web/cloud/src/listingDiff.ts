// listingDiff.ts — 版本清单差异（纯函数；从 uploads.ts 拆出，2026-10-08：便于单测，uploads 依赖 wasm 解压内核无法在 vitest 里导入）。

export interface ListingEntry {
  path: string;
  size: number;
  fingerprint?: string;
}

/** Phase G: 两份清单 diff → { added, removed, changed, total }（逐字移植）。 */
export function computeListingDiff(prev: ListingEntry[], next: ListingEntry[]) {
  const before = new Map(prev.map((f) => [f.path, f]));
  const after = new Map(next.map((f) => [f.path, f]));
  const added: string[] = [];
  const changed: string[] = [];
  const removed: string[] = [];
  for (const [p, file] of after) {
    if (!before.has(p)) added.push(p);
    else {
      const old = before.get(p)!;
      if (old.size !== file.size || old.fingerprint !== file.fingerprint) changed.push(p);
    }
  }
  for (const p of before.keys()) {
    if (!after.has(p)) removed.push(p);
  }
  const byPath = (a: string, b: string) => a.localeCompare(b);
  return {
    added: added.sort(byPath),
    removed: removed.sort(byPath),
    changed: changed.sort(byPath),
    total: next.length,
  };
}

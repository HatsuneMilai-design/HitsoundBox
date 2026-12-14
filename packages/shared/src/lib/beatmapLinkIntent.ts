/** 首页推荐 / Mod Queue 交给编辑器的单份内存请求；不写本机或云端存储。 */
export type BeatmapEditorQueueSource = { accountId: number | null } & (
  | { kind: 'mod_queue'; ownerOsuId: number; submissionId: string }
  | { kind: 'event_review'; postId: string; submissionId: string });

export type BeatmapEditorIntent =
  | { id: number; kind?: 'link'; url: string; source?: BeatmapEditorQueueSource; seekMs?: number }
  | {
      id: number;
      kind: 'osz';
      downloadUrl: string;
      filename: string;
      accountId?: number | null;
      beatmapId?: number | null;
      setId?: number | null;
      source?: BeatmapEditorQueueSource;
      seekMs?: number;
    };

let serial = 0;
let pending: BeatmapEditorIntent | null = null;

export function queueBeatmapEditorIntent(
  url: string,
  source?: BeatmapEditorQueueSource,
  seekMs?: number,
): BeatmapEditorIntent {
  pending = {
    id: ++serial,
    kind: 'link',
    url,
    ...(source ? { source } : {}),
    ...(seekMs !== undefined && Number.isFinite(seekMs) ? { seekMs } : {}),
  };
  return pending;
}

export function queueBeatmapOszEditorIntent(
  downloadUrl: string,
  filename: string,
  meta?: { accountId?: number | null; beatmapId?: number | null; setId?: number | null; source?: BeatmapEditorQueueSource; seekMs?: number },
): BeatmapEditorIntent {
  pending = {
    id: ++serial,
    kind: 'osz',
    downloadUrl,
    filename,
    ...(meta?.accountId !== undefined ? { accountId: meta.accountId } : {}),
    beatmapId: meta?.beatmapId ?? null,
    setId: meta?.setId ?? null,
    ...(meta?.source ? { source: meta.source } : {}),
    ...(meta?.seekMs !== undefined && Number.isFinite(meta.seekMs) ? { seekMs: meta.seekMs } : {}),
  };
  return pending;
}

export function getBeatmapEditorIntent(): BeatmapEditorIntent | null {
  return pending;
}

/** Drop stale queue navigation before starting any account-bound fetch or import. */
export function getEditorIntentForAccount(accountId: number | null): BeatmapEditorIntent | null {
  if ((pending?.source && pending.source.accountId !== accountId) ||
    (pending?.kind === 'osz' && pending.accountId !== undefined && pending.accountId !== accountId)) pending = null;
  return pending;
}

export function clearBeatmapEditorIntent(id: number): void {
  if (pending?.id === id) pending = null;
}

export function takeBeatmapEditorIntent(): BeatmapEditorIntent | null {
  const intent = pending;
  pending = null;
  return intent;
}

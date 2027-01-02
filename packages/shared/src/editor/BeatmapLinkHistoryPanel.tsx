import { useEffect, useState } from 'react';
import { FileMusic, History, Layers, X } from 'lucide-react';
import { EmptyState, SegmentedControl } from '../components/ui';
import type { BeatmapDownloadHistoryEntry } from '../lib/beatmapDownloadHistory';
import { BEATMAP_LINK_SOURCE_OPTIONS, describeBeatmapLinkEntry, formatBeatmapLinkTime, type BeatmapLinkSourcePref } from './beatmapLinkHistoryFormat';

export interface BeatmapLinkSourceControl {
  value: BeatmapLinkSourcePref;
  ariaLabel: string;
  onChange: (value: BeatmapLinkSourcePref) => void;
}

export interface BeatmapLinkHistoryPanelProps {
  entries: readonly BeatmapDownloadHistoryEntry[];
  activeIndex: number;
  busy: boolean;
  canClear: boolean;
  compact: boolean;
  source: BeatmapLinkSourceControl | null;
  onPick: (url: string) => void;
  onRemove: (url: string) => void;
  onClear: () => void;
}

export function BeatmapLinkHistoryPanel({ entries, activeIndex, busy, canClear, compact, source, onPick, onRemove, onClear }: BeatmapLinkHistoryPanelProps) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, []);
  return (
    <>
      <div className="flex items-center justify-between gap-2 px-3 pb-1 pt-2.5">
        <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-zinc-400">
          <History size={12} aria-hidden="true" />最近调取
          {entries.length > 0 && <span className="rounded-full bg-[#28243c] px-1.5 text-[10px] leading-4 tabular-nums text-zinc-400" data-testid="beatmap-link-history-count">{entries.length}</span>}
        </span>
        <button type="button" disabled={!canClear} className="-mr-1.5 h-6 cursor-pointer rounded px-1.5 text-[11px] text-zinc-500 transition-[background-color,color,opacity,transform] hover:bg-white/5 hover:text-red-300 enabled:active:scale-95 disabled:cursor-default disabled:opacity-40 disabled:hover:bg-transparent disabled:hover:text-zinc-500" onClick={onClear} data-testid="beatmap-link-history-clear">清空</button>
      </div>
      <div id="beatmap-link-history" role="listbox" aria-label="曾经调取的谱面链接" className={`beatmap-link-history-list ${compact ? 'min-h-0 ' : ''}max-h-72 overflow-y-auto px-1 pb-1`} data-wheel-scroll>
        {!entries.length && <EmptyState className="beatmap-link-history-empty" icon={<History size={18} aria-hidden="true" />} title="还没有调取记录" description="粘贴 osu! 谱面链接后会出现在这里" />}
        {entries.map((entry, index) => {
          const summary = describeBeatmapLinkEntry(entry.url);
          const Icon = summary.kind === 'set' ? Layers : FileMusic;
          const selected = index === activeIndex;
          const downloadedAt = new Date(entry.downloadedAt);
          return (
            <div key={entry.url} className="beatmap-link-history-row group relative">
              <button type="button" role="option" aria-selected={selected} id={`beatmap-link-history-${index}`} title={entry.url} disabled={busy} onClick={() => onPick(entry.url)}
                className={`flex w-full min-w-0 cursor-pointer items-center gap-2.5 rounded-md py-1.5 pl-1.5 pr-2 text-left transition-colors disabled:cursor-default disabled:opacity-50 ${selected ? 'bg-[#28243c]' : 'hover:bg-[#28243c]'}`}>
                <span className={`flex size-8 shrink-0 items-center justify-center rounded-md border transition-colors ${selected ? 'border-[#ff66ab]/40 bg-[#ff66ab]/15 text-[#ff8cc0]' : 'border-[#2f2c49] bg-[#1b192e] text-zinc-400 group-hover:border-[#ff66ab]/40 group-hover:bg-[#ff66ab]/15 group-hover:text-[#ff8cc0]'}`}>
                  <Icon size={15} aria-hidden="true" />
                </span>
                <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <span className="truncate text-[13px] font-medium leading-4 tabular-nums text-zinc-100">{summary.title}</span>
                  {summary.detail && <span className="truncate text-[11px] leading-4 tabular-nums text-zinc-500">{summary.detail}</span>}
                </span>
                <time dateTime={downloadedAt.toISOString()} title={downloadedAt.toLocaleString('zh-CN')} className="beatmap-link-history-time shrink-0 text-[11px] tabular-nums text-zinc-500 transition-opacity group-hover:opacity-0">{formatBeatmapLinkTime(entry.downloadedAt, now)}</time>
              </button>
              <button type="button" aria-label={`删除历史记录 ${entry.url}`} title="从记录中移除" onClick={() => onRemove(entry.url)}
                className="beatmap-link-history-remove absolute right-1.5 top-1/2 flex size-7 -translate-y-1/2 cursor-pointer items-center justify-center rounded-md text-zinc-500 opacity-0 pointer-events-none transition-[background-color,color,opacity] hover:bg-white/10 hover:text-red-300 focus-visible:pointer-events-auto focus-visible:bg-[#28243c] focus-visible:opacity-100 group-hover:pointer-events-auto group-hover:opacity-100">
                <X size={14} aria-hidden="true" />
              </button>
            </div>
          );
        })}
      </div>
      {source && (
        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5 border-t border-[#28243c] px-3 py-2" data-testid="beatmap-link-source-bar" onMouseDown={(event) => event.preventDefault()}>
          <span className="shrink-0 text-[11px] text-zinc-400">下载源</span>
          <SegmentedControl value={source.value} onValueChange={source.onChange} options={BEATMAP_LINK_SOURCE_OPTIONS} ariaLabel={source.ariaLabel} variant="pills" size="sm" className="flex-wrap justify-end" />
        </div>
      )}
    </>
  );
}

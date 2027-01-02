import { useEffect, useRef, useState, useSyncExternalStore, type KeyboardEvent } from 'react';
import { Download, LoaderCircle, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import {
  beatmapDownloadSourceLabel,
  downloadBeatmapArchive,
  formatDownloadSpeed,
  hasNativeBeatmapDownloader,
  hasNativeBeatmapSourcePrefController,
  parseBeatmapDownloadLink,
  readNativeBeatmapSourcePref,
  readWebBeatmapSourcePref,
  subscribeNativeBeatmapSourcePref,
  subscribeWebBeatmapSourcePref,
  writeNativeBeatmapSourcePref,
  writeWebBeatmapSourcePref,
} from '../lib/beatmapDownload';
import { clearBeatmapDownloadHistory, readBeatmapDownloadHistory, recordBeatmapDownloadHistory, removeBeatmapDownloadHistory } from '../lib/beatmapDownloadHistory';
import { clearBeatmapEditorIntent, getEditorIntentForAccount, type BeatmapEditorIntent } from '../lib/beatmapLinkIntent';
import { apiSessionVersion } from '../lib/api';
import { usePresence } from '../lib/usePresence';
import { useStore } from '../store';
import { BeatmapLinkHistoryPanel } from './BeatmapLinkHistoryPanel';
import { BeatmapLinkCache, type BeatmapLinkImportContext, type BeatmapLinkImportResult } from './beatmapLinkCache';
import { parseLiveRoomCodeFromInput } from './live/protocol';
import { useViewportPopup } from './useViewportPopup';
import { useDeviceAdaptation } from '../lib/useDeviceAdaptation';
import './BeatmapLinkInput.css';

interface Props {
  ready: boolean;
  onImport: (file: File, context: BeatmapLinkImportContext) => Promise<BeatmapLinkImportResult>;
  onImportBusyChange: (busy: boolean) => void;
  onIntentStart?: (intent: BeatmapEditorIntent) => void;
  onSeekToTime?: (ms: number) => void;
}
const bytesLabel = (bytes: number) => `${(bytes / 1024 / 1024).toFixed(1)} MB`;


export function BeatmapLinkInput({ ready, onImport, onImportBusyChange, onIntentStart, onSeekToTime }: Props) {
  const deviceAdaptation = useDeviceAdaptation();
  const activeView = useStore((s) => s.view);
  const [history, setHistory] = useState(readBeatmapDownloadHistory);
  const [input, setInput] = useState('');
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const [invalid, setInvalid] = useState<string | null>(null);
  const importRef = useRef(onImport);
  useEffect(() => { importRef.current = onImport; }, [onImport]);
  const seekRef = useRef(onSeekToTime);
  useEffect(() => { seekRef.current = onSeekToTime; }, [onSeekToTime]);
  const intentStartRef = useRef(onIntentStart);
  useEffect(() => { intentStartRef.current = onIntentStart; }, [onIntentStart]);
  const [cache] = useState(() => new BeatmapLinkCache({
    download: downloadBeatmapArchive,
    onDownloaded: (url) => setHistory(recordBeatmapDownloadHistory(url)),
    onFallbackNotice: (notice) => toast.info(notice),
  }));
  const state = useSyncExternalStore(cache.subscribe, cache.getSnapshot, cache.getSnapshot);
  const webSourcePref = useSyncExternalStore(
    subscribeWebBeatmapSourcePref,
    readWebBeatmapSourcePref,
    readWebBeatmapSourcePref,
  );
  const nativeSourcePref = useSyncExternalStore(
    subscribeNativeBeatmapSourcePref,
    readNativeBeatmapSourcePref,
    readNativeBeatmapSourcePref,
  );
  const isNativeDesktop = hasNativeBeatmapDownloader();
  const showNativeSourceBar = isNativeDesktop && hasNativeBeatmapSourcePrefController();
  const showSourceBar = !isNativeDesktop || showNativeSourceBar;
  const root = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const historyRef = useRef<HTMLDivElement>(null);
  const presence = usePresence(open ? history : null);
  useViewportPopup(root, historyRef, !!presence.value, undefined, deviceAdaptation);
  const busy = state.phase === 'downloading' || state.phase === 'importing';
  const progressLabel = state.progress.total ? `${Math.min(100, Math.floor(state.progress.loaded / state.progress.total * 100))}%` : bytesLabel(state.progress.loaded);
  const green = state.phase === 'ready' || state.phase === 'importing' || state.phase === 'loaded';
  useEffect(() => { onImportBusyChange(state.phase === 'importing'); }, [state.phase, onImportBusyChange]);

  useEffect(() => {
    let mounted = true;
    // 真实离开要消费请求；StrictMode 的模拟卸载只取消缓存，让下一次setup可重跑。
    const session = apiSessionVersion();
    const intentAccount = useStore.getState().user?.osu_id ?? null;
    const intent = getEditorIntentForAccount(intentAccount);
    const sameAccount = () => (!intent?.source && intent?.kind !== 'osz') || (session === apiSessionVersion() && (useStore.getState().user?.osu_id ?? null) === intentAccount);
    const controller = new AbortController();
    const leave = () => { controller.abort(); cache.clear(); if (intent) clearBeatmapEditorIntent(intent.id); };
    const unsubscribe = useStore.subscribe((next, previous) => {
      // store 的页面状态只在离开守卫批准后变化；不要在用户取消离开时清掉缓存。
      if ((previous.view === 'editor' && next.view !== 'editor') || !sameAccount()) leave();
    });
    const onPageHide = leave;
    window.addEventListener('pagehide', onPageHide);
    if (ready && intent && activeView === 'editor') {
      const commit = () => {
        if (!mounted || !sameAccount() || useStore.getState().view !== 'editor') return;
        intentStartRef.current?.(intent);
        if (intent.seekMs !== undefined && Number.isFinite(intent.seekMs)) seekRef.current?.(intent.seekMs);
      };
      if (intent.kind === 'osz') {
        void (async () => {
          try {
            const res = await fetch(intent.downloadUrl, { credentials: 'include', signal: controller.signal });
            if (!res.ok) {
              const errBody = (await res.json().catch(() => ({}))) as { error?: string };
              throw new Error(errBody.error || `下载 .osz 失败 (${res.status})`);
            }
            const blob = await res.blob();
            if (!mounted || controller.signal.aborted) return;
            const file = new File([blob], intent.filename, { type: 'application/x-osu-beatmap-archive' });
            const result = await importRef.current(file, {
              signal: controller.signal,
              isCurrent: () => mounted && sameAccount() && !controller.signal.aborted,
              beatmapId: intent.beatmapId ?? null,
              setId: intent.setId ?? null,
            });
            if (result === 'loaded' && !controller.signal.aborted) commit();
          } catch (error) {
            if (mounted && !controller.signal.aborted) {
              setInvalid(error instanceof Error ? error.message : String(error));
            }
          } finally {
            if (mounted) clearBeatmapEditorIntent(intent.id);
          }
        })();
      } else {
        setInput(intent.url);
        void (async () => {
          try {
            const target = parseBeatmapDownloadLink(intent.url);
            if (await cache.download(target)) {
              const result = await cache.load((file, context) => importRef.current(file, context));
              if (result === 'loaded') commit();
            }
          } catch (error) {
            if (mounted) setInvalid(error instanceof Error ? error.message : String(error));
          } finally {
            if (mounted) clearBeatmapEditorIntent(intent.id);
          }
        })();
      }
    }
    const onDesktopOpenLink = (event: Event) => {
      const detail = (event as CustomEvent<{ url?: string }>).detail;
      const url = typeof detail?.url === 'string' ? detail.url.trim() : '';
      if (!ready || !url) return;
      const latestIntent = getEditorIntentForAccount(useStore.getState().user?.osu_id ?? null);
      setInput(url);
      setInvalid(null);
      void (async () => {
        try {
          const target = parseBeatmapDownloadLink(url);
          if (await cache.download(target)) await cache.load((file, context) => importRef.current(file, context));
        } catch (error) {
          if (mounted) setInvalid(error instanceof Error ? error.message : String(error));
        } finally {
          if (mounted && latestIntent) clearBeatmapEditorIntent(latestIntent.id);
        }
      })();
    };
    window.addEventListener('hsb-desktop-open-beatmap-link', onDesktopOpenLink);
    return () => {
      mounted = false;
      controller.abort();
      unsubscribe(); window.removeEventListener('pagehide', onPageHide); window.removeEventListener('hsb-desktop-open-beatmap-link', onDesktopOpenLink); cache.clear();
    };
  }, [cache, ready, activeView]);

  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => { if (!root.current?.contains(event.target as Node)) setOpen(false); };
    window.addEventListener('pointerdown', outside, true);
    return () => window.removeEventListener('pointerdown', outside, true);
  }, [open]);
  useEffect(() => {
    if (open && active >= 0) document.getElementById(`beatmap-link-history-${active}`)?.scrollIntoView({ block: 'nearest' });
  }, [open, active]);

  const fetchLink = async (value: string) => {
    if (!ready || state.phase === 'importing') return;
    const liveCode = parseLiveRoomCodeFromInput(value, false);
    if (liveCode) {
      setInvalid(null);
      setInput('');
      setOpen(false);
      setActive(-1);
      useStore.getState().setLiveRoomCode(liveCode);
      return;
    }
    try {
      const target = parseBeatmapDownloadLink(value);
      setInvalid(null); setInput(target.url); setOpen(false); setActive(-1);
      await cache.download(target);
    } catch (error) {
      // 粘贴绕过 onChange；无效新链接也必须释放旧包，避免输入与加载按钮指向不同谱面。
      cache.clear(); setInvalid(error instanceof Error ? error.message : String(error));
    }
  };
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); setOpen(false); setActive(-1); }
    else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault(); setOpen(true);
      setActive((current) => history.length ? current < 0 ? event.key === 'ArrowDown' ? 0 : history.length - 1 : (current + (event.key === 'ArrowDown' ? 1 : -1) + history.length) % history.length : -1);
    } else if (event.key === 'Enter') {
      event.preventDefault(); void fetchLink(open && active >= 0 && history[active] ? history[active].url : input);
    }
  };
  const sourceLabel = beatmapDownloadSourceLabel(state.progress.source ?? state.archive?.source);
  const speedLabel = formatDownloadSpeed(state.progress.speedBytesPerSec);
  const status = invalid ?? state.error ?? (state.phase === 'downloading'
    ? `正在调取${sourceLabel ? ` [${sourceLabel}]` : ''} ${bytesLabel(state.progress.loaded)}${state.progress.total ? ` / ${bytesLabel(state.progress.total)}` : ''}${speedLabel ? ` · ${speedLabel}` : ''}`
    : state.phase === 'importing'
      ? '正在加载到编辑器'
      : state.phase === 'loaded'
        ? `已加载到编辑器${sourceLabel ? `（来源：${sourceLabel}）` : ''}`
        : state.phase === 'ready'
          ? `谱面已就绪${sourceLabel ? `（来源：${sourceLabel}）` : ''}`
          : '');

  return (
    <div ref={root} className="beatmap-link-field relative min-w-0 flex-1" data-testid="beatmap-link-field" data-tour="editor-link" data-wheel-scroll onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false); }}>
      <div className={`beatmap-link-box flex h-9 min-w-0 items-center gap-1 rounded-md border px-2 transition-colors ${green ? 'border-emerald-400 bg-[#022c22]/80' : invalid || state.error ? 'border-red-400 bg-[#1b192e]' : 'border-[#3c375b] bg-[#1b192e] focus-within:border-[#ff66ab]'}`}>
        {busy ? <LoaderCircle size={14} className="shrink-0 animate-spin text-emerald-300" aria-hidden="true" /> : <Download size={14} className={`shrink-0 ${green ? 'text-emerald-300' : 'text-zinc-400'}`} aria-hidden="true" />}
        <input ref={inputRef} className="h-full min-w-0 flex-1 bg-transparent text-[12px] text-zinc-100 outline-none placeholder:text-zinc-400" value={input}
          type="url" placeholder="粘贴谱面链接" aria-label="谱面链接" role="combobox" aria-autocomplete="list" aria-expanded={open} aria-controls="beatmap-link-history"
          aria-activedescendant={open && active >= 0 ? `beatmap-link-history-${active}` : undefined} disabled={!ready || state.phase === 'importing'}
          title={status || '粘贴 osu! 谱面链接，调取无视频 .osz'} data-testid="beatmap-link-input"
          onChange={(event) => {
            let same = false;
            try { same = parseBeatmapDownloadLink(event.target.value).url === state.url; } catch { /* 编辑到不完整链接时释放旧暂存。 */ }
            if (!same && state.phase !== 'idle') cache.clear();
            setInput(event.target.value); setInvalid(null); setActive(-1);
          }}
          onFocus={() => { setOpen(true); setActive(-1); }} onClick={() => setOpen(true)} onKeyDown={onKeyDown}
          onPaste={(event) => { const value = event.clipboardData.getData('text'); if (value.trim()) { event.preventDefault(); setInput(value.trim()); void fetchLink(value.trim()); } }} />
        {state.phase === 'downloading' && <span className="shrink-0 text-[11px] tabular-nums text-emerald-300" data-testid="beatmap-link-progress" aria-hidden="true">{progressLabel}</span>}
        {(state.phase === 'ready' || state.phase === 'loaded') && <button type="button" disabled={state.phase === 'loaded'} className="h-7 shrink-0 cursor-pointer rounded bg-emerald-400 px-2 text-[11px] font-medium text-black transition-[background-color,border-color,color,box-shadow,opacity,transform] hover:bg-emerald-300 enabled:active:scale-95 disabled:cursor-default disabled:bg-[#064e3b] disabled:text-[#a7f3d0]" onClick={() => void cache.load((file, context) => importRef.current(file, context))} data-testid="beatmap-link-load">{state.phase === 'loaded' ? '已加载' : '加载'}</button>}
        {(state.phase === 'ready' || state.phase === 'loaded' || state.phase === 'downloading' || state.phase === 'error') && <button type="button" className="flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded text-zinc-300 transition-[background-color,border-color,color,box-shadow,opacity,transform] hover:bg-white/10 hover:text-red-300 active:scale-90" aria-label="删除调取缓存" title="删除调取缓存" data-testid="beatmap-link-delete" onClick={() => { cache.clear(); setInput(''); setInvalid(null); }}><Trash2 size={14} /></button>}
      </div>
      <span role="status" aria-live="polite" className="sr-only" data-testid="beatmap-link-status">{status}</span>
      {(invalid || state.error) && <div className="pointer-events-none absolute left-0 top-full z-40 mt-1 max-w-full rounded border border-red-400/60 bg-[#151322] px-2 py-1 text-[11px] text-[#fecaca]" role="alert">{invalid ?? state.error}</div>}
      {presence.value && <div ref={historyRef} className={`${deviceAdaptation ? 'beatmap-link-history editor-viewport-popup' : 'absolute left-0 right-0 top-full z-50 mt-1 overflow-hidden'} anim-menu rounded-lg border border-[#2f2c49] bg-[#151322] shadow-xl shadow-black/60`} data-state={presence.state} data-testid="beatmap-link-history" data-wheel-scroll>
        <BeatmapLinkHistoryPanel
          entries={presence.value}
          activeIndex={active}
          busy={busy}
          canClear={history.length > 0}
          compact={deviceAdaptation}
          source={showSourceBar ? {
            value: showNativeSourceBar ? nativeSourcePref : webSourcePref,
            ariaLabel: showNativeSourceBar ? '客户端谱面下载源偏好' : '网页端谱面下载源偏好',
            onChange: (value) => { if (showNativeSourceBar) writeNativeBeatmapSourcePref(value); else writeWebBeatmapSourcePref(value); },
          } : null}
          onPick={(url) => void fetchLink(url)}
          onRemove={(url) => { setHistory(removeBeatmapDownloadHistory(url)); setActive(-1); }}
          onClear={() => { clearBeatmapDownloadHistory(); setHistory([]); setActive(-1); }}
        />
      </div>}
    </div>
  );
}

import { useEffect, useRef, useState } from 'react';
import type { CombinationRenderCache } from './combinationCache';
import { Waveform } from './Controls';
import { renderTrack, type CollectionInput } from './combination';
import { trackWaveformKey, summarizeWaveform, type TrackWaveformState, type TrackWaveformSummary } from './waveform';

// All cards share one rendering slot. A long list never opens sixteen offline graphs.
let queue: Promise<void> = Promise.resolve();
function enqueue<T>(work: () => Promise<T>, signal: AbortSignal): Promise<T> {
  const pending = queue.then(() => { signal.throwIfAborted(); return work(); });
  queue = pending.then(() => {}, () => {});
  return pending;
}
interface WaveKey { token: string; attempt: number }
interface WaveResult extends WaveKey { summary: TrackWaveformSummary | null; error: string }
function sameKey(a: WaveKey | null, b: WaveKey): boolean {
  return !!a && a.token === b.token && a.attempt === b.attempt;
}
/** 所有卡片常驻同一个波形组件，每卡只保留最多1200组峰值，不保留完整成品PCM。 */
export function TrackWaveform({ input, cache, active = false, enabled = true, onState, onError }: { input: CollectionInput; cache?: CombinationRenderCache; active?: boolean; enabled?: boolean; onState?: (state: TrackWaveformState) => void; onError?: (error: unknown) => void }) {
  const root = useRef<HTMLDivElement>(null), completed = useRef<WaveResult | null>(null), report = useRef(onError);
  const inputRef = useRef(input);
  useEffect(() => { inputRef.current = input; }, [input]);
  const [nearViewport, setNearViewport] = useState(() => typeof IntersectionObserver === 'undefined'), [attempt, setAttempt] = useState(0), [result, setResult] = useState<WaveResult | null>(null);
  const token = trackWaveformKey(input);
  useEffect(() => { report.current = onError; }, [onError]);
  useEffect(() => {
    const element = root.current; if (!element) return;
    if (typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(entries => {
      for (const entry of entries) if (entry.target === element) setNearViewport(entry.isIntersecting);
    }, { rootMargin: '240px 0px', threshold: 0 });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    const key: WaveKey = { token, attempt };
    if (!enabled || !nearViewport || sameKey(completed.current, key)) return;
    const snapshot = inputRef.current;
    const controller = new AbortController();
    const timer = setTimeout(() => { void enqueue(async () => {
      // renderTrack captures its own immutable parameter snapshot and applies this sound's gain.
      const buffer = await renderTrack({ ...snapshot, included: true }, { cache, signal: controller.signal });
      controller.signal.throwIfAborted();
      return summarizeWaveform(buffer, controller.signal);
    }, controller.signal).then(summary => {
      if (controller.signal.aborted) return;
      const next = { ...key, summary, error: '' }; completed.current = next; setResult(next);
    }, error => {
      if (controller.signal.aborted) return;
      const next = { ...key, summary: null, error: error instanceof Error ? error.message : '音效波形生成失败' };
      completed.current = next; setResult(next); report.current?.(error);
    }); }, 140);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [enabled, nearViewport, attempt, token, cache]);
  const current = sameKey(result, { token, attempt }) ? result : null;
  const summary = current?.summary ?? null, pending = enabled && nearViewport && !current, error = current?.error ?? '';
  useEffect(() => { if (active) onState?.({ key: token, summary, pending, error }); }, [active, onState, token, summary, pending, error]);
  return <div ref={root} className="workshop-track-wave">
    <Waveform summary={summary} pending={pending} />
    {current?.error && <div className="workshop-error" role="alert">{current.error}<button type="button" onClick={event => { event.stopPropagation(); setAttempt(value => value + 1); }}>重试波形</button></div>}
  </div>;
}

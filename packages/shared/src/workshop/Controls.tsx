import { HsbSlider } from '../components/ui';
import { useEffect, useRef, type CSSProperties } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { KEY_OFFSETS } from './input';
import { noteName } from './model';

export function Param({ label, value, min, max, step, unit = '', displayValue, disabled = false, onChange }: { label: string; value: number; min: number; max: number; step: number; unit?: string; displayValue?: string; disabled?: boolean; onChange: (value: number) => void }) {
  return <label className="workshop-param"><span>{label}<output>{displayValue ?? Number(value.toFixed(3))}{unit && ` ${unit}`}</output></span>
    <HsbSlider size="compact" disabled={disabled} aria-label={label} min={min} max={max} step={step} value={value} onValueChange={onChange} />
  </label>;
}
/** A bounded envelope lets inactive sound cards release their full rendered AudioBuffer. */
export interface WaveformSummary { min: Float32Array; max: Float32Array; duration: number }
export function Waveform({ buffer = null, summary = null, pending }: { buffer?: AudioBuffer | null; summary?: WaveformSummary | null; pending: boolean }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const element = canvas.current; if (!element) return;
    const draw = () => {
      const width = element.clientWidth, height = element.clientHeight, dpr = window.devicePixelRatio || 1;
      element.width = Math.round(width * dpr); element.height = Math.round(height * dpr);
      const ctx = element.getContext('2d'); if (!ctx) return;
      ctx.scale(dpr, dpr); ctx.clearRect(0, 0, width, height);
      ctx.strokeStyle = '#353151'; ctx.lineWidth = 1;
      for (let i = 1; i < 4; i++) { ctx.beginPath(); ctx.moveTo(width * i / 4, 0); ctx.lineTo(width * i / 4, height); ctx.stroke(); }
      ctx.beginPath(); ctx.moveTo(0, height / 2); ctx.lineTo(width, height / 2); ctx.stroke();
      if (!buffer && !summary) return;
      const channels = buffer ? Array.from({ length: buffer.numberOfChannels }, (_, ch) => buffer.getChannelData(ch)) : [];
      const length = buffer?.length ?? summary!.min.length;
      ctx.strokeStyle = '#ff83bb'; ctx.lineWidth = 1.5; ctx.beginPath();
      for (let x = 0; x < width; x++) {
        let low = 0, high = 0;
        const start = Math.floor(x * length / width), end = Math.min(length, Math.max(start + 1, Math.ceil((x + 1) * length / width)));
        if (buffer) for (const channel of channels) for (let i = start; i < end; i++) { low = Math.min(low, channel[i]); high = Math.max(high, channel[i]); }
        else for (let i = start; i < end; i++) { low = Math.min(low, summary!.min[i]); high = Math.max(high, summary!.max[i]); }
        ctx.moveTo(x, height / 2 - high * height * .43); ctx.lineTo(x, height / 2 - low * height * .43);
      }
      ctx.stroke();
    };
    const observer = new ResizeObserver(draw); observer.observe(element); draw();
    return () => observer.disconnect();
  }, [buffer, summary]);
  const duration = buffer?.duration ?? summary?.duration;
  return <div className="workshop-wave" aria-busy={pending}>
    <canvas ref={canvas} aria-label={buffer || summary ? '当前处理后音效的实际波形' : '等待生成音效波形'} role="img" />
    <div className="workshop-wave-scale"><span>0 s</span><span>{duration !== undefined ? `${duration.toFixed(3)} s` : '—'}</span></div>
    {pending && <span className="workshop-wave-status" role="status">正在更新波形…</span>}
  </div>;
}
export function Piano({ base, notes, selected, on, off }: { base: number; notes: number[]; selected: number; on: (id: string, note: number, velocity: number) => void; off: (id: string) => void }) {
  const scroll = useRef<HTMLDivElement>(null);
  let white = 0;
  return <><div className="workshop-piano-scroll" ref={scroll}><div className="workshop-piano" role="group" aria-label="两八度屏幕琴键">
    {[12, 13].map((count, octave) => {
      let rowWhite = 0;
      const whiteCount = octave === 0 ? 7 : 8;
      return <div key={octave} className="workshop-piano-octave" style={{ '--wk-white-count': whiteCount } as CSSProperties}>{Array.from({ length: count }, (_, localIndex) => {
      const index = octave * 12 + localIndex;
      const note = base + index, black = [1, 3, 6, 8, 10].includes(note % 12), x = white;
      const rowX = rowWhite;
      if (!black) { white++; rowWhite++; }
      const key = Object.entries(KEY_OFFSETS).find(([, offset]) => offset === index)?.[0].replace('Key', '').replace('Semicolon', '；');
      return <button key={note} type="button" aria-label={`琴键 ${noteName(note)}`} aria-pressed={notes.includes(note)}
        className={`workshop-key ${black ? 'is-black' : 'is-white'}${selected === note ? ' is-selected' : ''}`}
        style={{ '--wk-key-left': black ? `calc(${x} * (100% / 15) - 2.1%)` : `${x * 100 / 15}%`, '--wk-row-left': black ? `${(rowX - .3) * 100 / whiteCount}%` : `${rowX * 100 / whiteCount}%` } as CSSProperties}
        onPointerDown={event => {
          if (event.button !== 0) return;
          event.preventDefault(); event.currentTarget.setPointerCapture(event.pointerId);
          const rect = event.currentTarget.getBoundingClientRect();
          on(`pointer:${event.pointerId}`, note, Math.max(.25, Math.min(1, (event.clientY - rect.top) / rect.height + .2)));
        }}
        onPointerUp={event => { off(`pointer:${event.pointerId}`); }} onPointerCancel={event => off(`pointer:${event.pointerId}`)} onLostPointerCapture={event => off(`pointer:${event.pointerId}`)}
        onKeyDown={event => { if (['Enter', ' '].includes(event.key)) { event.preventDefault(); if (!event.repeat) on(`screen:${note}`, note, .8); } }}
        onKeyUp={event => { if (['Enter', ' '].includes(event.key)) { event.preventDefault(); off(`screen:${note}`); } }}
        onBlur={() => off(`screen:${note}`)}>
        <span>{noteName(note)}</span>{key && <kbd>{key}</kbd>}
      </button>;
    })}</div>; })}
  </div></div><div className="workshop-piano-navigation"><button aria-label="向左查看琴键" onClick={() => scroll.current?.scrollBy({ left: -220 })}><ChevronLeft size={16} aria-hidden="true" /></button><span>查看另一侧琴键</span><button aria-label="向右查看琴键" onClick={() => scroll.current?.scrollBy({ left: 220 })}><ChevronRight size={16} aria-hidden="true" /></button></div></>;
}

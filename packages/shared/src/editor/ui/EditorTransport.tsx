import type { ReactNode } from 'react';
import { Pause, Play, Repeat, Square } from 'lucide-react';

/** Playback chrome only; all time and audio operations stay in the existing controller. */
export function EditorTransport(props: {
  time: ReactNode;
  overview: ReactNode;
  playing: boolean;
  onPlay: () => void;
  onStop: () => void;
  rates: readonly number[];
  rate: number;
  onRate: (rate: number) => void;
  looping: boolean;
  onLoop: () => void;
}) {
  return (
    <div className="editor-transport" onKeyDown={event => {
      if ((event.key === ' ' || event.key === 'Enter') && event.target instanceof HTMLButtonElement) event.stopPropagation();
    }}>
      <div className="editor-time-readout">{props.time}</div>
      <div className="editor-overview-slot">{props.overview}</div>
      <div className="editor-transport-controls" data-testid="transport-controls">
        <button type="button" className="editor-play-button" onClick={props.onPlay} title="播放 / 暂停（Space）" data-testid="bottom-play-toggle" aria-pressed={props.playing}>
          {props.playing ? <Pause size={17} aria-hidden="true" /> : <Play size={17} aria-hidden="true" />}
          <span>{props.playing ? '暂停' : '播放'}</span>
        </button>
        <button type="button" className="editor-stop-button" onClick={props.onStop} title="停止（回到开头）" data-testid="bottom-stop"><Square size={14} aria-hidden="true" /><span>停止</span></button>
        <div className="editor-rate-group" role="group" aria-label="播放速度">
          {props.rates.map(rate => <button key={rate} type="button" aria-pressed={props.rate === rate}
            onClick={() => props.onRate(rate)} data-testid={`rate-${rate * 100}`}>{rate * 100}%</button>)}
        </div>
        <button type="button" className="editor-loop-button" onClick={props.onLoop} title="循环：播到末尾自动回到开头" aria-pressed={props.looping} data-testid="bottom-loop">
          <Repeat size={16} aria-hidden="true" /><span>循环</span>
        </button>
      </div>
    </div>
  );
}

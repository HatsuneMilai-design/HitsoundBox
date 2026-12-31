import { HsbSlider, SampleSetPicker, HsbCheckbox } from '../components/ui';
// 红 / 绿线浮窗（2026-10-08 自定义音效重做 阶段 5）：改该线的音效组 / 序号 / 音量 / 绿线 SV（每次修改一条可撤销命令；
// 音量与 SV 拖动由调用方在 onVolumeBegin / onVolumeEnd 之间折叠为一步撤销）。
// 2026-10-08 用户反馈后改为**点击**时间轴上的线标签才弹出（原悬停弹出）：浮窗顶部小箭头正对那条线，
// 时间轴滚动 / 播放时跟着线走（AnchoredTimingPointPopover 订阅锚点，只重渲染浮窗本身）；
// × / 浮窗内 Esc → onClose；点击外面由 EditorView 处理（按 data-testid="timing-popover" 认浮窗）。
// 定位 / 锚点仓库见 timingPopoverPlacement.ts。
// 2026-10-09 底部加「标记」勾选框（区域标记，仅限绿线，timeline/timingMarks.ts）：第一次勾 = 起点、再勾一条 = 终点；
// 有标记时显示条数与「全部取消」。已标记的绿线改哪项就同步到全部已标记的绿线（EditorView 处理，这里只回调）。

import { useSyncExternalStore } from 'react';
import { RotateCcw } from 'lucide-react';
import type { TimingPointRow } from './beatmap/types';
import { formatTime } from './core/formatTime';
import type { TimingMarkStatus, TimingPatch } from './timeline/timingMarks';
import { placeTimingPopover, type TimingAnchorStore } from './timingPopoverPlacement';
import { CommitNumberInput, DecimalCommitInput } from './CommitNumberInput';
import { bpmFromBeatLength, beatLengthFromSv, clampSv, svFromBeatLength } from './timing/timingPanelModel';

export interface TimingPointPopoverProps {
  row: TimingPointRow;
  /** 视口坐标（fixed 定位）+ 箭头。 */
  position: { left: number; top: number; arrowX: number; arrowVisible: boolean };
  /** 绿线的 SV 显示（如 1.25×）；红线忽略。 */
  svText: string;
  /** 谱面里已有的序号（快捷项）。 */
  usedIndices: number[];
  onChange: (patch: TimingPatch) => void;
  onVolumeBegin: (label?: string) => void;
  onVolumeEnd: () => void;
  onClose: (reason?: 'escape') => void;
  /** 这条线的标记状态（勾选 / 起点终点角色 / 已标记条数）。 */
  mark: TimingMarkStatus;
  onMark: (on: boolean) => void;
  onClearMarks: () => void;
}

export function TimingPointPopover(props: TimingPointPopoverProps) {
  const { row } = props;
  const bpm = Math.round(bpmFromBeatLength(row.beatLength) * 100) / 100;
  const sv = svFromBeatLength(row.beatLength);
  const indexChips = [0, ...props.usedIndices.filter((i) => i > 0)];
  const accent = row.uninherited ? '#ff6666' : '#66cc66';

  return (
    <div
      className="anim-popover fixed z-50 flex w-64 flex-col gap-0 overflow-visible rounded-lg border border-[#3c375b] bg-[#151322] text-xs shadow-xl shadow-black/50"
      style={{
        left: props.position.left,
        top: props.position.top,
        '--timing-popover-top': `${props.position.top}px`,
        borderTopColor: accent,
        borderTopWidth: 2,
        '--hsb-accent': accent,
        '--hsb-on-accent': '#1a0d0d',
        '--hsb-slider-fill': accent,
        '--hsb-slider-thumb': row.uninherited ? '#ffb8b8' : '#b8f0b8',
        '--hsb-slider-thumb-hover': accent,
        '--hsb-slider-glow': row.uninherited ? 'rgb(255 102 102 / 26%)' : 'rgb(102 204 102 / 26%)',
        // 进场从箭头处展开（2026-10-09 弹窗过渡）；箭头隐藏（线滚出可见范围）时从顶部中间
        transformOrigin: props.position.arrowVisible ? `${props.position.arrowX}px 0` : '50% 0',
      } as React.CSSProperties}
      data-testid="timing-popover"
      onKeyDown={(e) => {
        if (e.key !== 'Escape') return;
        // 不再冒泡成全局「取消 / 清除选择」。
        e.stopPropagation();
        e.preventDefault();
        props.onClose('escape');
      }}
    >
      {props.position.arrowVisible && (
        <div
          className="pointer-events-none absolute top-[-6px] h-2 w-2 -translate-x-1/2 rotate-45 border-l-2 border-t-2 bg-[#151322]"
          style={{ left: props.position.arrowX, borderColor: accent }}
          data-testid="tp-arrow"
        />
      )}
      <div className="flex items-start gap-2 px-3 pt-2.5 pb-2" data-testid="tp-title">
        <span
          className="mt-1 h-2 w-2 shrink-0 rounded-full"
          style={{ background: accent, boxShadow: `0 0 8px ${accent}` }}
        />
        <div className="min-w-0 flex-1 leading-tight">
          <div className="text-[12px] font-semibold" style={{ color: accent }}>
            {row.uninherited ? '红线' : '绿线'}
          </div>
          <div className="mt-0.5 flex items-baseline gap-1.5 text-[11px]">
            <span className="font-mono tabular-nums text-zinc-200">{formatTime(row.time)}</span>
            <span className="text-zinc-600">·</span>
            <span className="tabular-nums text-zinc-400">
              {row.uninherited ? `${bpm} BPM` : props.svText || `${(Math.round(sv * 100) / 100).toFixed(2)}×`}
            </span>
          </div>
        </div>
        <button
          type="button"
          className="-mr-1 ml-auto inline-flex h-5 w-5 cursor-pointer items-center justify-center rounded text-[13px] leading-none text-zinc-500 transition-[background-color,border-color,color,box-shadow,opacity,transform] hover:bg-[#28243c] hover:text-zinc-100 active:scale-90"
          title="关闭（Esc）"
          aria-label="关闭"
          data-testid="tp-close"
          onClick={() => props.onClose()}
        >
          ×
        </button>
      </div>
      <div className="h-px bg-[#2b2842]" />

      <div className="flex flex-col gap-2.5 px-3 py-2.5">
        <div className="grid grid-cols-[40px_1fr] items-center gap-2">
          <span className="text-[11px] text-zinc-500" title="SampleSet">
            音效组
          </span>
          <SampleSetPicker
            value={row.sampleSet}
            onValueChange={(sampleSet) => props.onChange({ sampleSet })}
            testIdPrefix="tp-bank"
          />
        </div>

        <div className="grid grid-cols-[40px_1fr] items-center gap-2">
          <span className="text-[11px] text-zinc-500">序号</span>
          <div role="group" aria-label="序号" className="hsb-segmented is-pills is-sm flex flex-wrap items-center gap-1">
            {indexChips.map((i) => (
              <button
                key={i}
                type="button"
                aria-pressed={row.sampleIndex === i}
                className="hsb-segmented-item min-w-7"
                data-testid={`tp-index-chip-${i}`}
                title={i === 0 ? '用默认音效' : `用谱面音效组序号 ${i}`}
                onClick={() => props.onChange({ sampleIndex: i })}
              >
                {i === 0 ? '默认' : i}
              </button>
            ))}
            <CommitNumberInput
              min={0}
              title="自定义序号"
              className="h-6 w-12 rounded-[7px] border border-[#2b2842] bg-[#1b192e] px-1.5 text-center text-[11px] tabular-nums text-zinc-100 outline-hidden [appearance:textfield] focus:border-[var(--hsb-accent)] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
              style={!indexChips.includes(row.sampleIndex) ? { borderColor: accent } : undefined}
              value={row.sampleIndex}
              data-testid="tp-index"
              onCommit={(n) => props.onChange({ sampleIndex: Math.max(0, n) })}
            />
          </div>
        </div>

        {!row.uninherited && (
          <div className="grid grid-cols-[40px_1fr] items-center gap-2">
            <span className="text-[11px] text-zinc-500" title="滑条速度 (Slider Velocity)">
              滑条SV
            </span>
            <div className="flex items-center gap-1.5">
              <HsbSlider
                size="compact"
                min={0.1}
                max={10}
                step={0.01}
                wheelStep={0.05}
                bipolar={false}
                className="min-w-0 flex-1"
                value={sv}
                data-testid="tp-sv"
                onPointerDown={() => props.onVolumeBegin('修改滑条速度')}
                onPointerUp={props.onVolumeEnd}
                onPointerCancel={props.onVolumeEnd}
                onWheelBegin={() => props.onVolumeBegin('修改滑条速度')}
                onWheelEnd={props.onVolumeEnd}
                onValueChange={(nextSv) => props.onChange({ beatLength: beatLengthFromSv(clampSv(nextSv)) })}
              />
              <DecimalCommitInput
                min={0.1}
                max={10}
                step={0.05}
                decimals={2}
                title="滑条速度（0.10–10.00×）"
                className="h-6 w-12 rounded-[7px] border border-[#2b2842] bg-[#1b192e] px-1 text-center text-[11px] tabular-nums text-zinc-100 outline-hidden [appearance:textfield] focus:border-[var(--hsb-accent)] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
                value={sv}
                data-testid="tp-sv-input"
                onCommit={(nextSv) => props.onChange({ beatLength: beatLengthFromSv(clampSv(nextSv)) })}
              />
              <button
                type="button"
                className="inline-flex h-6 shrink-0 cursor-pointer items-center justify-center gap-0.5 rounded-[7px] border border-[#2b2842] bg-[#1b192e] px-1.5 text-[10px] text-zinc-300 transition-colors hover:border-[#3c375b] hover:bg-[#25223c] hover:text-white"
                title="重置为 1.00×"
                data-testid="tp-sv-reset"
                onClick={() => props.onChange({ beatLength: beatLengthFromSv(1) })}
              >
                <RotateCcw size={10} aria-hidden="true" />
              </button>
            </div>
          </div>
        )}

        <div className="grid grid-cols-[40px_1fr] items-center gap-2">
          <span className="text-[11px] text-zinc-500">音量</span>
          <div className="flex items-center gap-2">
            <HsbSlider
              size="compact"
              min={5}
              max={100}
              step={1}
              wheelStep={5}
              className="min-w-0 flex-1"
              value={row.volume}
              data-testid="tp-volume"
              onPointerDown={() => props.onVolumeBegin('修改音量')}
              onPointerUp={props.onVolumeEnd}
              onPointerCancel={props.onVolumeEnd}
              onWheelBegin={() => props.onVolumeBegin('修改音量')}
              onWheelEnd={props.onVolumeEnd}
              onValueChange={(nextVolume) => props.onChange({ volume: Math.min(100, Math.max(5, Math.round(nextVolume))) })}
            />
            <span className="w-9 text-right text-[11px] tabular-nums text-zinc-200" data-testid="tp-volume-text">
              {row.volume}%
            </span>
          </div>
        </div>
      </div>

      {!row.uninherited && (
        <div
          className="flex h-9 items-center gap-2 rounded-b-lg border-t border-[#2b2842] bg-[#110f1c] px-3"
          data-testid="tp-mark-row"
        >
          <label className="flex cursor-pointer items-center gap-1.5 text-[11px] text-zinc-300">
            <HsbCheckbox
              className="h-3.5 w-3.5 cursor-pointer accent-[#ff66ab]"
              checked={props.mark.checked}
              data-testid="tp-mark"
              onChange={(e) => props.onMark(e.target.checked)}
            />
            标记
            {props.mark.role && (
              <span
                className="rounded px-1.5 py-px text-[10px] font-medium"
                style={{ color: accent, background: `${accent}22` }}
              >
                {props.mark.role === 'start' ? '起点' : '终点'}
              </span>
            )}
          </label>
          {props.mark.count > 0 && (
            <>
              <span
                className={`ml-auto tabular-nums text-[10px] ${props.mark.checked ? '' : 'text-zinc-500'}`}
                style={props.mark.checked ? { color: accent } : undefined}
                data-testid="tp-mark-count"
              >
                {props.mark.count} 条
              </span>
              <button
                type="button"
                className="h-5 cursor-pointer rounded px-1.5 text-[10px] text-zinc-400 transition-[background-color,border-color,color,box-shadow,opacity,transform] hover:bg-[#28243c] hover:text-zinc-100 active:scale-95"
                data-testid="tp-mark-clear"
                onClick={props.onClearMarks}
              >
                全部取消
              </button>
            </>
          )}
        </div>
      )}
    </div>
  );
}

/** 跟线走的浮窗：订阅锚点（时间轴滚动 / 播放时只重渲染浮窗本身，不牵动整个编辑器）。 */
export function AnchoredTimingPointPopover(
  props: Omit<TimingPointPopoverProps, 'position'> & { anchorStore: TimingAnchorStore },
) {
  const { anchorStore, ...rest } = props;
  const anchor = useSyncExternalStore(anchorStore.subscribe, anchorStore.get);
  if (!anchor) return null;
  const place = placeTimingPopover(anchor.x, { minX: anchor.minX, maxX: anchor.maxX, viewW: window.innerWidth });
  return <TimingPointPopover {...rest} position={{ ...place, top: anchor.top + 7 }} />;
}

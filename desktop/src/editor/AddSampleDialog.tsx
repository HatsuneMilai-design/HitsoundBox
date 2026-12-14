import { SampleSetPicker, HsbCheckbox } from '@/components/ui';
// 拖入音效浮窗（2026-10-08 自定义音效重做 阶段 3）：左侧音效拖进编辑区后弹出，选择
// 音效组 / 子音效 / 序号，预览自动命名（{bank}-{name}{序号}.{扩展名}，序号 1 无后缀），
// 确认后加入谱面音效组（一步撤销）。受控纯函数组件：状态在 EditorView（AddSampleDialogState），
// 文件名预览 / 替换提示由调用方用 hitsound/addSample 计算后传入。

import type { PresenceState } from '../lib/usePresence';
import { EDITOR_MODAL_ATTR, editorModalAttr } from './editorModal';
import { CommitNumberInput } from './CommitNumberInput';
import type { SampleSetName } from './beatmap/types';
import type { SampleImpact } from './hitsound/sampleImpact';
import { SampleImpactSummary } from './SampleImpactSummary';
import { BEATMAP_SAMPLE_NAMES, type BeatmapSampleName } from './hitsound/beatmapSamples';

export interface AddSampleDialogState {
  entryKey: string;
  entryName: string;
  bank: SampleSetName;
  name: BeatmapSampleName;
  index: number;
  /** 确认后同时应用到选中物件（设组 / 开对应音效 / 应用序号，见 hitsound/sampleIndexOps）。 */
  applyToSelection: boolean;
  /** 本机文件导入：确认时写入工程资产。 */
  localFile?: File;
  /** 本机文件试听 URL（取消 / 确认后释放）。 */
  localUrl?: string;
}

export interface AddSampleDialogProps {
  impact?: SampleImpact | null;
  state: AddSampleDialogState;
  /** 进 / 出场（lib/usePresence）。 */
  presence?: PresenceState;
  /** 当前选中物件数（0 = 「同时应用」禁用）。 */
  selectionCount: number;
  /** 谱面里已有的序号（快捷项）。 */
  usedIndices: number[];
  /** 自动命名预览。 */
  fileName: string;
  /** 同名已存在时被替换文件的显示名；null = 新增。 */
  replaces: string | null;
  onChange: (patch: Partial<Pick<AddSampleDialogState, 'bank' | 'name' | 'index' | 'applyToSelection'>>) => void;
  onAudition: () => void;
  onConfirm: () => void;
  onCancel: () => void;
}

const chip =
  'inline-flex h-8 cursor-pointer items-center justify-center rounded-md px-2.5 text-[12px] transition-colors bg-[#1b192e] text-zinc-300 hover:bg-[#28243c]';
const chipOn = 'bg-[#ff66ab] text-black hover:bg-[#ff66ab]';

export function AddSampleDialog(props: AddSampleDialogProps) {
  const { state } = props;
  const nextIndex = Math.max(0, ...props.usedIndices) + 1;
  // Esc = 取消由 EditorView 的 useModalEscape 接管（本组件保持无 hook 的受控纯函数）。

  return (
    <div
      className="anim-overlay fixed inset-0 z-50 flex items-center justify-center bg-black/60"
      {...{ [EDITOR_MODAL_ATTR]: editorModalAttr(props.presence) }}
      data-wheel-scroll
      data-state={props.presence ?? 'open'}
      onClick={props.onCancel}
    >
      <div
        className="anim-dialog flex max-h-[90dvh] w-[min(460px,calc(100vw-24px))] flex-col gap-3 overflow-y-auto rounded border border-[#3c375b] bg-[#151322] p-4 shadow-xl"
        data-state={props.presence ?? 'open'}
        onClick={(e) => e.stopPropagation()}
        data-testid="add-sample-dialog"
      >
        <div className="text-sm font-medium text-zinc-100">加入谱面音效组</div>

        <div className="flex items-center gap-2 rounded bg-[#0d0b15] px-2 py-1.5" data-testid="as-entry">
          <button
            className="flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-full bg-[#ff66ab]/15 text-[11px] text-[#ff66ab] hover:bg-[#ff66ab] hover:text-black"
            title="试听"
            data-testid="as-audition"
            onClick={props.onAudition}
          >
            ▶
          </button>
          <span className="min-w-0 flex-1 truncate text-[12px] text-zinc-200" title={state.entryKey}>
            {state.entryName}
          </span>
        </div>

        <div>
          <div className="mb-1 text-[11px] text-zinc-500">音效组</div>
          <div className="flex gap-1.5">
            <SampleSetPicker value={state.bank} onValueChange={(bank) => props.onChange({ bank })} testIdPrefix="as-bank" />
          </div>
        </div>

        <div>
          <div className="mb-1 text-[11px] text-zinc-500">子音效</div>
          <div className="grid grid-cols-4 gap-1.5">
            {BEATMAP_SAMPLE_NAMES.map((n) => (
              <button
                key={n}
                className={`${chip} ${state.name === n ? chipOn : ''}`}
                data-testid={`as-name-${n}`}
                onClick={() => props.onChange({ name: n })}
              >
                {n}
              </button>
            ))}
          </div>
        </div>

        <div>
          <div className="mb-1 text-[11px] text-zinc-500">序号</div>
          <div className="flex flex-wrap items-center gap-1.5">
            <CommitNumberInput
              min={1}
              className="h-8 w-20 rounded-md bg-[#1b192e] px-2 text-[12px] text-zinc-100 outline-hidden focus:ring-1 focus:ring-[#ff66ab]"
              value={state.index}
              data-testid="as-index"
              onCommit={(n) => props.onChange({ index: Math.max(1, n) })}
            />
            {props.usedIndices.map((i) => (
              <button
                key={i}
                className={`${chip} ${state.index === i ? chipOn : ''}`}
                data-testid={`as-index-chip-${i}`}
                title={`用已有的序号 ${i}`}
                onClick={() => props.onChange({ index: i })}
              >
                {i}
              </button>
            ))}
            <button
              className={chip}
              data-testid="as-index-new"
              title="新开一个序号（已有最大序号 + 1）"
              onClick={() => props.onChange({ index: nextIndex })}
            >
              新序号 {nextIndex}
            </button>
          </div>
        </div>

        <div className="rounded bg-[#0d0b15] px-2 py-1.5 text-[12px] text-zinc-300" data-testid="as-filename">
          文件名：<span className="font-mono text-[#ff9cc8]">{props.fileName}</span>
        </div>
        {props.replaces && (
          <div className="text-[11px] text-amber-400" data-testid="as-replace-warning">
            谱面里已有同名音效「{props.replaces}」，确认后将被替换（可撤销）。
          </div>
        )}

        <label
          className={`flex items-center gap-2 text-[12px] ${props.selectionCount === 0 ? 'text-zinc-600' : 'text-zinc-300'}`}
          data-testid="as-apply-label"
        >
          <HsbCheckbox
            className="h-4 w-4 accent-[#ff66ab]"
            data-testid="as-apply"
            checked={props.selectionCount > 0 && state.applyToSelection}
            disabled={props.selectionCount === 0}
            onChange={(e) => props.onChange({ applyToSelection: e.target.checked })}
          />
          {props.selectionCount === 0
            ? '同时应用到选中物件（当前没有选中物件）'
            : `同时应用到选中物件（${props.selectionCount} 个：设组、开对应音效、按需插绿线）`}
        </label>

        {props.impact && <SampleImpactSummary impact={props.impact} />}
        <div className="text-[11px] text-zinc-400">加入或替换文件也会影响其他使用此组、子音效和序号的物件。</div>

        <div className="flex justify-end gap-2">
          <button className={chip} data-testid="as-cancel" onClick={props.onCancel}>
            取消
          </button>
          <button className={`${chip} ${chipOn}`} data-testid="as-confirm" onClick={props.onConfirm}>
            加入
          </button>
        </div>
      </div>
    </div>
  );
}

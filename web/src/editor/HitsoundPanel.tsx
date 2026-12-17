import { HsbCheckbox } from '@/components/ui';
// Hitsound 面板（EDITOR_MIGRATION_PLAN §L）：选中物件时编辑其 hitSound/hitSample
// （滑条含逐节点子面板）；无选中时编辑「放置默认值」（新物件继承，见 tools.ts）。
// 所有物件修改走 history 命令（面板一次操作 = 一步 undo；volume 拖拽由调用方
// begin/end 折叠事务）。右键功能开启时切换 bank/Addition 试听新组合（2026-10-13）；
// 关闭时维持只改数据。转盘行 ▶ 为显式试听。

import type { HitObject, HitSample, HitSoundFlags, SampleSetName, Slider, Spinner } from './beatmap/types';
import { ADDITION_ICONS } from './additionIcons';
import type { MissingRefInfo } from './hitsound/libraryBinding';
import type { PartFocus } from './hitsound/nodeFocus';
import { selectionAdditionState, selectionBankState, type SoundCarrier } from './hitsound/selectionState';
import { defaultHitSample, defaultHitSound } from './objects/hitObject';
import { AppSelect } from '@/components/ui/app-select';

const BANKS: { value: SampleSetName; label: string; full: string }[] = [
  { value: 'normal', label: 'N', full: 'Normal' },
  { value: 'soft', label: 'S', full: 'Soft' },
  { value: 'drum', label: 'D', full: 'Drum' },
];

/** 多选 bank 不一致时的下拉占位（lazer TernaryState.Indeterminate）。 */
const MIXED_LABEL = '— 选中物件不一致 —';

const NO_FLAGS: HitSoundFlags = { whistle: false, finish: false, clap: false };

const ADDITIONS: { flag: keyof HitSoundFlags; label: string; hotkey: string }[] = [
  { flag: 'whistle', label: 'Whistle', hotkey: 'W' },
  { flag: 'finish', label: 'Finish', hotkey: 'E' },
  { flag: 'clap', label: 'Clap', hotkey: 'R' },
];

/** 键位提示（EditorView 由 Shortcut Manager 实时计算；缺省 = 默认键位文案）。 */
export interface HitsoundHotkeys {
  whistle: string;
  finish: string;
  clap: string;
  /** SampleSet Auto/Normal/Soft/Drum 四个动作的键位（formatBindingGroup，默认「Shift+Q/W/E/R」）。 */
  sampleSet: string;
  /** Additions Auto/Normal/Soft/Drum（默认「Ctrl+Q/W/E/R」）。 */
  additions: string;
}

const DEFAULT_HOTKEYS: HitsoundHotkeys = {
  whistle: 'W',
  finish: 'E',
  clap: 'R',
  sampleSet: 'Shift+Q/W/E/R',
  additions: 'Ctrl+Q/W/E/R',
};

const chip =
  'rounded px-1.5 py-0.5 text-[10px] transition-[background-color,border-color,color,box-shadow,opacity,transform] bg-[#1b192e] text-zinc-400 hover:bg-[#28243c] active:scale-95 cursor-pointer';

/** 布局整改（§6 参考 stable）：面板控件加大——节点行按钮、复制/粘贴/替换入口。 */
const bigChip =
  'inline-flex h-8 items-center justify-center rounded-md px-2.5 text-[11px] font-medium transition-[background-color,border-color,color,box-shadow,opacity,transform] bg-[#1b192e] text-zinc-300 hover:bg-[#28243c] active:scale-95 cursor-pointer';
/** 大号下拉（Sampleset/Additions 带标签）。 */
const bigSelect =
  'h-10 w-full cursor-pointer rounded-md bg-[#1b192e] px-2 text-[13px] text-zinc-200 outline-hidden transition-[background-color,border-color,color,box-shadow,opacity,transform] hover:bg-[#28243c] active:scale-[0.99]';

export interface HitsoundPanelProps {
  /** Browser preference only; does not edit objects or participate in beatmap history. */
  skinSounds?: { enabled: boolean; available: boolean; busy: boolean; onChange: (value: boolean) => void };
  /** 选中物件（按时间排序；空数组 = 编辑放置默认值）。 */
  targets: HitObject[];
  /** 放置默认值（无选中时显示/编辑；null = 未设置，跟随上一物件继承）。 */
  defaults: { hitSound: HitSoundFlags; hitSample: HitSample } | null;
  /** 缺失样本数（resolver 清单；导出警告预览）。 */
  missingCount: number;
  onToggleAddition: (flag: keyof HitSoundFlags) => void;
  /**
   * scope（ppy 对齐，2026-10-08）：normal = SampleSet（只改 hitnormal 侧，附加组 Auto 自动跟随、
   * 显式附加组不动）；addition = Additions。'auto' = 继承（inherit 标记，.osu 0）。
   */
  onSetBank: (scope: 'normal' | 'addition', bank: SampleSetName | 'auto') => void;
  /**
   * 当前聚焦部位（Playfield 点击 / Tab 循环同一写口）。2026-10-08 用户定：不再弹单独的部位卡，
   * 面板保持统一样式，控件显示并作用于聚焦部位（节点 = edgeSounds/edgeSets；身子 = 滑条本体）；
   * 标题标出部位；身子上 Finish / Clap 禁用（ppy 身子只有 sliderslide / sliderwhistle）。
   */
  focusedPart?: PartFocus | null;
  /**
   * 2026-10-07：单选转盘时的 spinnerspin 规格（bank/音量/SpinsRequired；null = SpinsRequired 0，
   * autoplay 不转 → 不发声）。
   */
  spinnerSpin?: { bank: SampleSetName; volume: number; spinsRequired: number } | null;
  /** 转盘 spinnerspin 试听（1s：300ms 淡入 + 该转盘开头 1s 的 autoplay 变频）。 */
  onAuditionSpinnerSpin?: () => void;
  /**
   * Phase 7：缺失引用清单（exists 判定为 'no' 的音效库条目）。
   * 「查找重绑」→ 跳到音效面板搜索并进入重绑模式。
   */
  missingRefs?: MissingRefInfo[];
  onLocateMissing?: (entryKey: string) => void;
  /** Phase 6（Sound Editor）：键位提示与 Shortcut Manager 联动（缺省显示默认键位）。 */
  hotkeys?: HitsoundHotkeys;
  /**
   * 右键快速加音效（2026-10-08，「功能」菜单开关打开时传；null / 缺省 = 关）：放置默认值同时是右键预设。
   * 无选中 → 标题标出「右键预设」；有选中 → 顶部显示预设文案（面板此时显示的是选中物件）。
   * 用法说明只写在帮助里（helpContent.ts，用户定：编辑区不放说明文字）。
   */
  quickHitsound?: { summary: string } | null;
}

/** entryKey 短名（basename）。 */
function entryKeyShort(key: string): string {
  const path = key.slice(key.indexOf('|') + 1);
  return path.split('/').pop() ?? path;
}

function nodeLabel(index: number, spanCount: number): string {
  if (index === 0) return '头';
  if (index === spanCount) return '尾';
  return `折返${index}`;
}

export function HitsoundPanel(props: HitsoundPanelProps) {
  const { targets, defaults } = props;
  const hotkeys = props.hotkeys ?? DEFAULT_HOTKEYS;
  const first: HitObject | null = targets[0] ?? null;
  // 显示值（2026-10-08 ppy 对齐）：汇总全部选中物件的全部样本组（滑条含每个节点，
  // lazer SelectionState 三态）；无选中 = 放置默认值；未设置 = 数据层默认
  // （defaultHitSample 全继承 → 两下拉 Auto，与 EditorView.mutatePlacementDefaults 起点同源）。
  const slider: Slider | null = targets.length === 1 && first?.kind === 'slider' ? (first as Slider) : null;
  const spinner: Spinner | null = targets.length === 1 && first?.kind === 'spinner' ? (first as Spinner) : null;
  const bankFull = (bank: SampleSetName | undefined) => BANKS.find((b) => b.value === bank)?.full ?? bank ?? '—';
  // 部位聚焦（防御：过滤陈旧越界下标，空集视为无聚焦；reconcile 正常已钳制）。
  const part = props.focusedPart ?? null;
  const focusedNodes =
    slider !== null && part?.kind === 'nodes'
      ? part.nodeIndices.filter((i) => i >= 0 && i <= slider.spanCount)
      : [];
  const nodeFocused = focusedNodes.length > 0;
  const bodyFocused = slider !== null && part?.kind === 'body';
  // 聚焦部位时面板显示该部位自己的值（2026-10-08 统一面板）：节点 = 聚焦节点的 edgeSounds/edgeSets；
  // 身子 = 滑条本体（不含节点）。
  const carriers: SoundCarrier[] =
    slider && nodeFocused
      ? focusedNodes.map((i) => ({
          hitSound: slider.edgeSounds[i] ?? NO_FLAGS,
          hitSample: slider.edgeSets[i] ?? slider.hitSample,
        }))
      : slider && bodyFocused
        ? [{ hitSound: slider.hitSound, hitSample: slider.hitSample }]
        : targets.length > 0
          ? targets
          : [{ hitSound: defaults?.hitSound ?? defaultHitSound(), hitSample: defaults?.hitSample ?? defaultHitSample() }];
  const partLabel = slider && nodeFocused
    ? focusedNodes.map((i) => nodeLabel(i, slider.spanCount)).join(' / ')
    : bodyFocused
      ? '身子'
      : '';

  /** SampleSet = hitnormal 的 bank（normal 侧）；'' = 选中物件不一致。 */
  const normalBankValue = selectionBankState(carriers, 'normal');
  /** Additions = whistle/finish/clap 的 bank；Auto = 跟随 SampleSet。 */
  const addBankValue = selectionBankState(carriers, 'addition');

  return (
    <div className="@container flex flex-col gap-3 text-xs" data-testid="hitsound-panel">
      {/* 标题 / 关闭由外层卡片提供（2026-10-08 可拆卡片），这里只留当前编辑对象 */}
      <div className="flex items-center">
        <span className="text-[11px] text-zinc-500" data-testid="hitsound-target">
          {targets.length > 0
            ? `选中 ${targets.length} 个${partLabel ? ` · ${partLabel}` : ''}`
            : props.quickHitsound
              ? '放置默认值 · 右键预设'
              : defaults
                ? '放置默认值'
                : '放置默认值（未设置）'}
        </span>
      </div>
      {props.skinSounds && (
        <label
          className={`inline-flex w-fit items-center gap-2 text-[11px] text-zinc-300 ${props.skinSounds.busy ? 'cursor-default opacity-50' : 'cursor-pointer'}`}
          title={`${props.skinSounds.available ? '' : '当前皮肤没有可用的自定义音效，将使用官方默认音效。'}开启时谱面指定的音效优先，缺少时使用皮肤音效，再回退官方默认音效；关闭只停用皮肤音效，不改变皮肤外观或谱面。`}
        >
          <HsbCheckbox
            className="h-3.5 w-3.5 accent-[#ff66ab] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#ff66ab]"
            checked={props.skinSounds.enabled}
            disabled={props.skinSounds.busy}
            onChange={event => props.skinSounds?.onChange(event.target.checked)}
            data-testid="hs-skin-sounds-toggle"
          />
          使用皮肤音效
        </label>
      )}
      {props.quickHitsound && targets.length > 0 && (
        <div className="truncate rounded-md border border-[#ff66ab]/30 px-2 py-1 text-[11px] text-zinc-400" data-testid="hs-quick-preset" title={props.quickHitsound.summary}>
          <span className="text-[#ff9cc8]">右键预设</span> {props.quickHitsound.summary}
        </div>
      )}

      {/* 卡片宽 ≥420px（浮窗拉宽）时两个下拉并排，下沿对齐 */}
      <div className="grid items-end gap-3 @min-[420px]:grid-cols-2" data-testid="hs-bank-row">
        <div>
          <div className="mb-1 text-[11px] text-zinc-500">SampleSet</div>
          <AppSelect
            className={bigSelect}
            value={normalBankValue}
            data-testid="hs-bank-select"
            onChange={(e) => props.onSetBank('normal', e.target.value as SampleSetName | 'auto')}
          >
            {normalBankValue === '' && (
              <option value="" disabled>
                {MIXED_LABEL}
              </option>
            )}
            <option value="auto">Auto</option>
            {BANKS.map((b) => (
              <option key={b.value} value={b.value}>
                  {b.full}
              </option>
            ))}
          </AppSelect>
        </div>

        <div data-tour="editor-additions">
          <div className="mb-1 text-[11px] text-zinc-500">Additions</div>
          <AppSelect
            className={bigSelect}
            value={addBankValue}
            data-testid="hs-addbank-select"
            onChange={(e) => props.onSetBank('addition', e.target.value as SampleSetName | 'auto')}
          >
            {addBankValue === '' && (
              <option value="" disabled>
                {MIXED_LABEL}
              </option>
            )}
            <option value="auto">Auto</option>
            {BANKS.map((b) => (
              <option key={b.value} value={b.value}>
                  {b.full}
              </option>
            ))}
          </AppSelect>
        </div>
      </div>

      <div>
        {/* 卡片宽 ≥540px 时三个大按钮横排 */}
        <div className="grid gap-2 @min-[540px]:grid-cols-3" data-testid="hs-addition-grid">
          {ADDITIONS.map((a) => {
            // 三态（lazer TernaryState）：all = 全部样本组都有；some = 部分有（按下 = 全部打开）。
            const state = selectionAdditionState(carriers, a.flag);
            const on = state === 'all';
            const Icon = ADDITION_ICONS[a.flag];
            // 身子只有 sliderslide / sliderwhistle 两种循环（ppy）：Finish / Clap 不作用于身子。
            const disabled = bodyFocused && a.flag !== 'whistle';
            return (
              <button
                key={a.flag}
                data-testid={`hs-flag-${a.flag}`}
                data-state={state}
                disabled={disabled}
                title={
                  disabled
                    ? '滑条身子只有 sliderslide / sliderwhistle：Finish / Clap 不作用于身子'
                    : `快捷键 ${hotkeys[a.flag]}${state === 'some' ? '（部分物件/节点已开，按下 = 全部打开）' : ''}`
                }
                className={`flex h-[100px] w-full min-w-[140px] cursor-pointer items-center gap-3 rounded-xl border px-4 text-left transition-[background-color,border-color,color,box-shadow,opacity,transform] enabled:active:scale-[0.98] enabled:active:brightness-95 disabled:cursor-not-allowed disabled:opacity-35 ${
                  on
                    ? 'border-[#ff66ab] text-[#ff9cc8] hover:border-[#ff8fc0]'
                    : state === 'some'
                      ? 'border-dashed border-[#ff66ab]/60 bg-[#1b192e] text-zinc-300 hover:bg-[#28243c]'
                      : 'border-[#28243c] bg-[#1b192e] text-zinc-400 hover:bg-[#28243c]'
                }`}
                onClick={() => props.onToggleAddition(a.flag)}
              >
                <Icon active={on} />
                <span className="flex flex-col gap-0.5">
                  <span className={`text-sm font-semibold ${on ? 'text-[#ff9cc8]' : 'text-zinc-200'}`}>
                    {a.label}
                    {state === 'some' && <span className="ml-1.5 text-[11px] font-normal text-[#ff9cc8]">部分</span>}
                  </span>
                  <span className="text-[11px] text-zinc-500">快捷键 {hotkeys[a.flag]}</span>
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {spinner && (
        <div className="flex items-center gap-2 rounded-lg border border-[#28243c] bg-[#1b192e] p-2.5" data-testid="hs-spinner-spin">
          {props.spinnerSpin ? (
            <>
              <span className="min-w-0 flex-1 truncate text-[12px] text-zinc-200">
                {bankFull(props.spinnerSpin.bank)} · spinnerspin
              </span>
              <span className="shrink-0 text-[10px] tabular-nums text-zinc-500">音量 {props.spinnerSpin.volume} · {props.spinnerSpin.spinsRequired} 圈</span>
              <button
                className={bigChip}
                data-testid="hs-spinner-spin-audition"
                title="试听转盘循环音（1s：300ms 淡入 + 该转盘开头 1s 的 autoplay 变频）"
                onClick={() => props.onAuditionSpinnerSpin?.()}
              >
                ▶
              </button>
            </>
          ) : (
            <span className="text-[10px] leading-4 text-zinc-500">转盘过短（SpinsRequired = 0）：autoplay 不转，不发 spinnerspin</span>
          )}
        </div>
      )}

      {props.missingCount > 0 && (
        <div className="text-[10px] text-amber-400" data-testid="hs-missing">
          缺失样本：{props.missingCount}
        </div>
      )}

      {props.missingRefs && props.missingRefs.length > 0 && (
        <div data-testid="hs-missing-refs">
          <div className="mb-1 text-[10px] text-amber-400">缺失引用（{props.missingRefs.length}）</div>
          <div className="flex flex-col gap-1">
            {props.missingRefs.map((m) => (
              <div key={m.entryKey} className="flex items-center gap-1 text-[10px]" data-testid="hs-missing-ref">
                <span className="min-w-0 flex-1 truncate text-zinc-400" title={m.entryKey}>
                  {entryKeyShort(m.entryKey)}
                </span>
                <span className="shrink-0 tabular-nums text-zinc-600">
                  {m.objects > 0 ? `${m.objects} 物件` : ''}
                  {m.files.length > 0 ? `${m.objects > 0 ? ' · ' : ''}谱面音效 ${m.files.join('/')}` : ''}
                </span>
                <button
                  className={chip}
                  data-testid="hs-missing-locate"
                  title="跳到音效面板搜索该条目并重绑"
                  onClick={() => props.onLocateMissing?.(m.entryKey)}
                >
                  查找重绑
                </button>
              </div>
            ))}
          </div>
        </div>
      )}

    </div>
  );
}

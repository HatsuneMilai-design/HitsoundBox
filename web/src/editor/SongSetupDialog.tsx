import { HsbSlider, HsbSwitch } from '@/components/ui';
import { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowUpRight,
  Check,
  Copy,
  FilePlus2,
  Gauge,
  Image as ImageIcon,
  Music,
  Palette,
  Plus,
  Sliders,
  SlidersHorizontal,
  Sparkles,
  Tag,
  Timer,
  X,
} from 'lucide-react';
import { AppSelect } from '@/components/ui/app-select';
import { usePresence } from '../lib/usePresence';
import {
  draftFromBeatmap,
  hexToRgb,
  rgbToHex,
  songSetupFieldTab,
  type CreateDifficultyMode,
  type SongSetupDraft,
  type SongSetupErrorField,
  type SongSetupMode,
  type SongSetupTabId,
} from './beatmap/songSetup';
import type { EditorBeatmapData, SampleSetName } from './beatmap/types';
import {
  approachPreempt,
  circleRadius,
  clampDifficultyValue,
  hitWindows,
} from './core/difficulty';
import { editorModalAttr, useModalEscape } from './editorModal';
import './SongSetupDialog.css';

export interface SongSetupDialogProps {
  open: boolean;
  mode: SongSetupMode;
  initialTab?: SongSetupTabId;
  beatmap: EditorBeatmapData;
  currentTimeMs: number;
  imageChoices: readonly string[];
  imagePreviewUrls?: Readonly<Record<string, string>>;
  onClose: () => void;
  onSubmit: (
    draft: SongSetupDraft,
    createMode: CreateDifficultyMode,
  ) => Promise<{ ok: true } | { ok: false; error: string; field?: SongSetupErrorField }>;
}

const TABS: { id: SongSetupTabId; label: string; icon: typeof Sliders }[] = [
  { id: 'general', label: '常规', icon: Sliders },
  { id: 'metadata', label: '元数据', icon: Tag },
  { id: 'difficulty', label: '难度', icon: Gauge },
  { id: 'design', label: '颜色与外观', icon: Palette },
];

const TICK_RATE_CHOICES = [0.5, 1, 2, 3, 4];


function isLightRgb(rgb: readonly [number, number, number]): boolean {
  return 0.299 * rgb[0] + 0.587 * rgb[1] + 0.114 * rgb[2] > 165;
}

function difficultyTelemetry(key: 'hp' | 'cs' | 'od' | 'ar', raw: number): string {
  if (!Number.isFinite(raw)) return '待输入数值';
  const v = clampDifficultyValue(raw);
  switch (key) {
    case 'hp':
      return v <= 3 ? '宽松掉血' : v <= 6 ? '标准掉血' : v <= 8 ? '较快掉血' : '高压掉血';
    case 'cs':
      return `半径 ${circleRadius(v).toFixed(1)} osu!px`;
    case 'od':
      return `300 ±${hitWindows(v).great.toFixed(1)} ms`;
    case 'ar':
      return `缩圈 ${approachPreempt(v)} ms`;
  }
}

interface SwitchCardProps {
  label: string;
  subLabel: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
}

function SwitchCard({ label, subLabel, checked, onChange }: SwitchCardProps) {
  return (
    <label className="hsb-ss-switch-card" data-checked={checked}>
      <span className="hsb-ss-switch-text">
        <strong>{label}</strong>
        <span>{subLabel}</span>
      </span>
      <HsbSwitch checked={checked} onCheckedChange={onChange} />
    </label>
  );
}

function inferErrorField(message: string): SongSetupErrorField | undefined {
  if (message.includes('难度名') || message.includes('Version')) return 'version';
  if (message.includes('Combo')) return 'comboColours';
  return undefined;
}

export function SongSetupDialog(props: SongSetupDialogProps) {
  const presence = usePresence(props.open);
  const dialogRef = useRef<HTMLDivElement>(null);
  const [tab, setTab] = useState<SongSetupTabId>('metadata');
  const [createMode, setCreateMode] = useState<CreateDifficultyMode>('empty');
  const [draft, setDraft] = useState<SongSetupDraft>(() => draftFromBeatmap(props.beatmap, props.mode));
  const [busy, setBusy] = useState(false);
  const [errorState, setErrorState] = useState<{ message: string; field?: SongSetupErrorField } | null>(null);
  const [highlightedField, setHighlightedField] = useState<SongSetupErrorField | null>(null);
  const [jumpNonce, setJumpNonce] = useState(0);

  const sessionKey = `${props.open ? '1' : '0'}:${props.mode}:${props.initialTab ?? ''}:${props.beatmap.metadata.version}`;
  const [prevKey, setPrevKey] = useState(sessionKey);
  if (prevKey !== sessionKey) {
    setPrevKey(sessionKey);
    if (props.open) {
      setTab(props.initialTab ?? (props.mode === 'create' ? 'metadata' : 'general'));
      setCreateMode('empty');
      setDraft(draftFromBeatmap(props.beatmap, props.mode));
      setBusy(false);
      setErrorState(null);
      setHighlightedField(null);
      setJumpNonce(0);
    }
  }

  const opened = props.open && presence.state !== 'closed';
  useModalEscape(opened, props.onClose, busy);

  useEffect(() => {
    if (jumpNonce === 0 || !highlightedField) return;
    const raf = window.requestAnimationFrame(() => {
      const target = dialogRef.current?.querySelector<HTMLElement>(
        `[data-setup-field="${highlightedField}"]`,
      );
      if (!target) return;
      target.classList.remove('is-pulsing');
      void target.offsetWidth;
      target.classList.add('is-pulsing');
      target.scrollIntoView({ behavior: 'smooth', block: 'center' });
      const focusable = target.querySelector<HTMLElement>(
        'input:not([type="hidden"]):not(:disabled), button:not(:disabled), [tabindex]:not([tabindex="-1"])',
      );
      if (focusable) {
        focusable.focus({ preventScroll: true });
        if (
          focusable instanceof HTMLInputElement &&
          (focusable.type === 'text' || focusable.type === 'number' || !focusable.type)
        ) {
          focusable.select();
        }
      }
    });
    return () => window.cancelAnimationFrame(raf);
  }, [jumpNonce, highlightedField]);

  if (!presence.value) return null;

  const update = <K extends keyof SongSetupDraft>(key: K, value: SongSetupDraft[K]) => {
    setErrorState(null);
    setHighlightedField(null);
    setDraft((prev) => ({ ...prev, [key]: value }));
  };

  const handleConfirm = async () => {
    if (busy) return;
    setBusy(true);
    setErrorState(null);
    try {
      const res = await props.onSubmit(draft, createMode);
      if (!res.ok) {
        setErrorState({
          message: res.error,
          field: res.field ?? inferErrorField(res.error),
        });
        return;
      }
      props.onClose();
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      setErrorState({ message, field: inferErrorField(message) });
    } finally {
      setBusy(false);
    }
  };

  const errorField = errorState?.field;
  const errorTab = errorField ? songSetupFieldTab(errorField) : null;
  const errorTabLabel = errorTab ? TABS.find((t) => t.id === errorTab)?.label : undefined;

  const handleJumpToError = () => {
    if (!errorField || !errorTab) return;
    setTab(errorTab);
    setHighlightedField(errorField);
    setJumpNonce((n) => n + 1);
  };

  const fieldHighlightProps = (field: SongSetupErrorField) => ({
    'data-setup-field': field,
    'data-error-highlight': highlightedField === field ? 'true' : undefined,
  });

  const addComboColour = () => {
    if (draft.comboColours.length >= 8) return;
    update('comboColours', [...draft.comboColours, [255, 102, 171]]);
  };

  const backgroundOptions = Array.from(
    new Set([
      ...(draft.backgroundFilename ? [draft.backgroundFilename] : []),
      ...props.imageChoices,
    ]),
  );

  const combo1Rgb = draft.comboColours[0] ?? [255, 102, 171];
  const combo1Hex = rgbToHex(combo1Rgb);
  const sliderBodyColor = draft.sliderTrackOverride
    ? rgbToHex(draft.sliderTrackOverride)
    : `rgba(${combo1Rgb[0]}, ${combo1Rgb[1]}, ${combo1Rgb[2]}, 0.42)`;
  const sliderBorderColor = draft.sliderBorder ? rgbToHex(draft.sliderBorder) : '#ffffff';
  const bgPreviewUrl = draft.backgroundFilename
    ? props.imagePreviewUrls?.[draft.backgroundFilename.toLowerCase()]
    : undefined;

  return (
    <div
      className="hsb-song-setup-overlay"
      data-editor-modal={editorModalAttr(presence.state)}
      data-state={presence.state}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !busy) props.onClose();
      }}
    >
      <div
        ref={dialogRef}
        className="hsb-song-setup-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="hsb-song-setup-title"
        data-testid="song-setup-dialog"
      >
        <div className="hsb-song-setup-head">
          <div className="hsb-song-setup-title-wrap">
            <span className="hsb-song-setup-badge" aria-hidden="true">
              {props.mode === 'create' ? <FilePlus2 size={18} /> : <SlidersHorizontal size={18} />}
            </span>
            <div>
              <div className="hsb-song-setup-title-row">
                <h2 id="hsb-song-setup-title">
                  {props.mode === 'create' ? '新建难度' : '谱面设置'}
                </h2>
                <span className="hsb-song-setup-kicker">
                  {props.mode === 'create' ? 'osu! 官方设置' : 'Song Setup'}
                </span>
              </div>
              <div className="hsb-song-setup-sub">
                {props.mode === 'create' ? (
                  '新建难度后会自动重置 BeatmapID 为 0，并切换至新难度编辑'
                ) : (
                  <>
                    <span>正在编辑</span>
                    <span className="hsb-ss-diff-pill">
                      {props.beatmap.metadata.version || '(未命名难度)'}
                    </span>
                  </>
                )}
              </div>
            </div>
          </div>
          <button
            type="button"
            className="hsb-song-setup-close"
            aria-label="关闭"
            disabled={busy}
            onClick={props.onClose}
          >
            <X size={16} />
          </button>
        </div>

        {props.mode === 'create' && (
          <div className="hsb-song-setup-create-mode" role="group" aria-label="创建起点">
            <button
              type="button"
              className="hsb-song-setup-mode-card"
              aria-pressed={createMode === 'empty'}
              data-testid="new-diff-mode-empty"
              onClick={() => setCreateMode('empty')}
            >
              <span className="hsb-ss-mode-icon" aria-hidden="true">
                <Sparkles size={16} />
              </span>
              <span className="hsb-ss-mode-copy">
                <strong>清空物件（空白难度）</strong>
                <span>保留音频、背景、红绿线、配色与音效组，清空圆圈/滑条/休息段</span>
              </span>
              <span className="hsb-ss-mode-check" aria-hidden="true">
                {createMode === 'empty' && <Check size={12} />}
              </span>
            </button>
            <button
              type="button"
              className="hsb-song-setup-mode-card"
              aria-pressed={createMode === 'copy'}
              data-testid="new-diff-mode-copy"
              onClick={() => setCreateMode('copy')}
            >
              <span className="hsb-ss-mode-icon" aria-hidden="true">
                <Copy size={16} />
              </span>
              <span className="hsb-ss-mode-copy">
                <strong>复制当前难度</strong>
                <span>完整复制当前难度的物件、休息段、红绿线与基础参数作为起点</span>
              </span>
              <span className="hsb-ss-mode-check" aria-hidden="true">
                {createMode === 'copy' && <Check size={12} />}
              </span>
            </button>
          </div>
        )}

        <div className="hsb-song-setup-tabs-wrap">
          <div className="hsb-song-setup-tablist" role="tablist">
            {TABS.map((t) => {
              const Icon = t.icon;
              return (
                <button
                  key={t.id}
                  type="button"
                  role="tab"
                  aria-selected={tab === t.id}
                  className="hsb-song-setup-tab"
                  data-testid={`song-setup-tab-${t.id}`}
                  onClick={() => setTab(t.id)}
                >
                  <Icon size={14} aria-hidden="true" />
                  <span>{t.label}</span>
                  {errorTab === t.id && <span className="hsb-ss-tab-error-dot" aria-hidden="true" />}
                </button>
              );
            })}
          </div>
        </div>

        <div className="hsb-song-setup-body" data-wheel-scroll>
          {tab === 'general' && (
            <>
              <section className="hsb-ss-section">
                <h3 className="hsb-ss-section-title">主音频与时间点</h3>
                <div className="hsb-ss-audio-bar">
                  <span className="hsb-ss-audio-icon" aria-hidden="true">
                    <Music size={15} />
                  </span>
                  <div className="hsb-ss-audio-meta">
                    <span className="hsb-ss-audio-label">音频文件（AudioFilename）</span>
                    <strong className="hsb-ss-audio-name">
                      {draft.audioFilename || '（未关联主音轨）'}
                    </strong>
                  </div>
                  <span className="hsb-ss-audio-hint">替换主音轨请前往「查看当前图谱文件」</span>
                </div>

                <div className="hsb-ss-grid">
                  <label className="hsb-ss-field" {...fieldHighlightProps('audioLeadIn')}>
                    <span className="hsb-ss-label">
                      <strong>开场前奏延迟</strong>
                      <span>AudioLeadIn</span>
                    </span>
                    <div className="hsb-ss-num-wrap">
                      <input
                        type="number"
                        className="hsb-ss-num-input"
                        min={0}
                        max={600000}
                        step={10}
                        value={Number.isFinite(draft.audioLeadIn) ? draft.audioLeadIn : ''}
                        onChange={(e) =>
                          update('audioLeadIn', e.target.value === '' ? Number.NaN : Number(e.target.value))
                        }
                      />
                      <span className="hsb-ss-unit">ms</span>
                    </div>
                  </label>

                  <div className="hsb-ss-field" {...fieldHighlightProps('previewTime')}>
                    <label className="hsb-ss-label" htmlFor="hsb-ss-preview-time">
                      <strong>选曲预览时间点</strong>
                      <span>PreviewTime</span>
                    </label>
                    <div className="hsb-ss-inline">
                      <div className="hsb-ss-num-wrap">
                        <input
                          id="hsb-ss-preview-time"
                          type="number"
                          className="hsb-ss-num-input"
                          min={-1}
                          max={3600000}
                          step={1}
                          value={Number.isFinite(draft.previewTime) ? draft.previewTime : ''}
                          onChange={(e) =>
                            update('previewTime', e.target.value === '' ? Number.NaN : Number(e.target.value))
                          }
                        />
                        <span className="hsb-ss-unit">ms</span>
                      </div>
                      <button
                        type="button"
                        className="hsb-ss-mini-btn"
                        onClick={() => update('previewTime', Math.max(0, Math.round(props.currentTimeMs)))}
                      >
                        <Timer size={13} aria-hidden="true" />
                        <span>设为当前位置</span>
                      </button>
                    </div>
                  </div>
                </div>
              </section>

              <section className="hsb-ss-section">
                <h3 className="hsb-ss-section-title">音效与堆叠</h3>
                <div className="hsb-ss-grid">
                  <div className="hsb-ss-field" {...fieldHighlightProps('previewTime')}>
                    <span className="hsb-ss-label">
                      <strong>默认音效组</strong>
                      <span>SampleSet</span>
                    </span>
                    <AppSelect
                      className="hsb-ss-select"
                      value={draft.sampleSet}
                      onChange={(e) => update('sampleSet', e.target.value as SampleSetName)}
                    >
                      <option value="normal">Normal（默认）</option>
                      <option value="soft">Soft（柔和）</option>
                      <option value="drum">Drum（鼓组）</option>
                    </AppSelect>
                  </div>

                  <label className="hsb-ss-field" {...fieldHighlightProps('sampleVolume')}>
                    <span className="hsb-ss-label">
                      <strong>默认音效音量</strong>
                      <span className="hsb-ss-value-pill">{draft.sampleVolume}%</span>
                    </span>
                    <div className="hsb-ss-range-box">
                      <HsbSlider
                        size="compact"
                        className="hsb-ss-range"
                        min={0}
                        max={100}
                        step={1}
                        value={draft.sampleVolume}
                        onChange={(e) => update('sampleVolume', Number(e.target.value))}
                      />
                    </div>
                  </label>

                  <div className="hsb-ss-field" {...fieldHighlightProps('countdown')}>
                    <span className="hsb-ss-label">
                      <strong>开场倒计时</strong>
                      <span>Countdown</span>
                    </span>
                    <AppSelect
                      className="hsb-ss-select"
                      value={String(draft.countdown)}
                      onChange={(e) => update('countdown', Number(e.target.value))}
                    >
                      <option value="0">0 · 无倒计时</option>
                      <option value="1">1 · 正常速度（Normal）</option>
                      <option value="2">2 · 半速（Half）</option>
                      <option value="3">3 · 倍速（Double）</option>
                    </AppSelect>
                  </div>

                  <label className="hsb-ss-field" {...fieldHighlightProps('stackLeniency')}>
                    <span className="hsb-ss-label">
                      <strong>物件堆叠宽容度</strong>
                      <span className="hsb-ss-value-pill">{draft.stackLeniency.toFixed(1)}</span>
                    </span>
                    <div className="hsb-ss-range-box">
                      <HsbSlider
                        size="compact"
                        className="hsb-ss-range"
                        min={0}
                        max={1}
                        step={0.1}
                        value={draft.stackLeniency}
                        onChange={(e) => update('stackLeniency', Number(e.target.value))}
                      />
                    </div>
                  </label>
                </div>
              </section>

              <section className="hsb-ss-section">
                <h3 className="hsb-ss-section-title">播放与呈现开关</h3>
                <div className="hsb-ss-switch-grid">
                  <SwitchCard
                    label="休息段启用宽屏黑边"
                    subLabel="LetterboxInBreaks"
                    checked={draft.letterboxInBreaks}
                    onChange={(checked) => update('letterboxInBreaks', checked)}
                  />
                  <SwitchCard
                    label="宽屏故事板"
                    subLabel="WidescreenStoryboard"
                    checked={draft.widescreenStoryboard}
                    onChange={(checked) => update('widescreenStoryboard', checked)}
                  />
                  <SwitchCard
                    label="光敏性警告"
                    subLabel="EpilepsyWarning"
                    checked={draft.epilepsyWarning}
                    onChange={(checked) => update('epilepsyWarning', checked)}
                  />
                  <SwitchCard
                    label="音效随倍速变调"
                    subLabel="SamplesMatchPlaybackRate"
                    checked={draft.samplesMatchPlaybackRate}
                    onChange={(checked) => update('samplesMatchPlaybackRate', checked)}
                  />
                </div>
              </section>
            </>
          )}

          {tab === 'metadata' && (
            <>
              <section className="hsb-ss-section">
                <h3 className="hsb-ss-section-title">当前难度专属</h3>
                <div className="hsb-ss-grid">
                  <label className="hsb-ss-field" {...fieldHighlightProps('audioLeadIn')}>
                    <span className="hsb-ss-label">
                      <strong>
                        难度名称（Version）
                        <em className="hsb-ss-required-pill">必填</em>
                      </strong>
                    </span>
                    <input
                      className="hsb-ss-input"
                      data-testid="song-setup-version-input"
                      placeholder="例如 Insane / Extra / Hitsound"
                      value={draft.version}
                      onChange={(e) => update('version', e.target.value)}
                    />
                  </label>

                  <label className="hsb-ss-field">
                    <span className="hsb-ss-label">
                      <strong>作图者</strong>
                      <span>Creator</span>
                    </span>
                    <input
                      className="hsb-ss-input"
                      value={draft.creator}
                      onChange={(e) => update('creator', e.target.value)}
                    />
                  </label>
                </div>
              </section>

              <section className="hsb-ss-section">
                <h3 className="hsb-ss-section-title">谱面集共享信息</h3>
                <div className="hsb-ss-grid">
                  <label className="hsb-ss-field" {...fieldHighlightProps('audioLeadIn')}>
                    <span className="hsb-ss-label">
                      <strong>艺术家（罗马音）</strong>
                      <span>Artist</span>
                    </span>
                    <input
                      className="hsb-ss-input"
                      value={draft.artist}
                      onChange={(e) => update('artist', e.target.value)}
                    />
                  </label>
                  <label className="hsb-ss-field">
                    <span className="hsb-ss-label">
                      <strong>艺术家原名</strong>
                      <span>ArtistUnicode</span>
                    </span>
                    <input
                      className="hsb-ss-input"
                      value={draft.artistUnicode}
                      onChange={(e) => update('artistUnicode', e.target.value)}
                    />
                  </label>

                  <label className="hsb-ss-field">
                    <span className="hsb-ss-label">
                      <strong>曲名（罗马音）</strong>
                      <span>Title</span>
                    </span>
                    <input
                      className="hsb-ss-input"
                      value={draft.title}
                      onChange={(e) => update('title', e.target.value)}
                    />
                  </label>
                  <label className="hsb-ss-field">
                    <span className="hsb-ss-label">
                      <strong>曲名原文</strong>
                      <span>TitleUnicode</span>
                    </span>
                    <input
                      className="hsb-ss-input"
                      value={draft.titleUnicode}
                      onChange={(e) => update('titleUnicode', e.target.value)}
                    />
                  </label>

                  <label className="hsb-ss-field is-full">
                    <span className="hsb-ss-label">
                      <strong>来源</strong>
                      <span>Source</span>
                    </span>
                    <input
                      className="hsb-ss-input"
                      value={draft.source}
                      onChange={(e) => update('source', e.target.value)}
                    />
                  </label>
                  <label className="hsb-ss-field is-full">
                    <span className="hsb-ss-label">
                      <strong>搜索标签（空格分隔）</strong>
                      <span>Tags</span>
                    </span>
                    <input
                      className="hsb-ss-input"
                      value={draft.tags}
                      onChange={(e) => update('tags', e.target.value)}
                    />
                  </label>
                </div>
              </section>
            </>
          )}

          {tab === 'difficulty' && (
            <>
              <section className="hsb-ss-section">
                <h3 className="hsb-ss-section-title">核心难度参数（HP / CS / OD / AR）</h3>
                <div className="hsb-ss-diff-list">
                  {(
                    [
                      { key: 'hp', code: 'HP', title: '掉血速率', tone: 'rose' },
                      { key: 'cs', code: 'CS', title: '圆圈大小', tone: 'sky' },
                      { key: 'od', code: 'OD', title: '判定严苛度', tone: 'violet' },
                      { key: 'ar', code: 'AR', title: '缩圈速度', tone: 'pink' },
                    ] as const
                  ).map((row) => {
                    const val = draft[row.key];
                    return (
                      <div key={row.key} className="hsb-ss-diff-row" {...fieldHighlightProps(row.key)}>
                        <div className="hsb-ss-diff-meta">
                          <span className={`hsb-ss-metric-badge is-${row.tone}`}>{row.code}</span>
                          <div className="hsb-ss-diff-text">
                            <strong>{row.title}</strong>
                            <span>{difficultyTelemetry(row.key, val)}</span>
                          </div>
                        </div>
                        <HsbSlider
                          size="compact"
                          className="hsb-ss-range"
                          min={0}
                          max={10}
                          step={0.1}
                          value={Number.isFinite(val) ? val : 5}
                          onChange={(e) => update(row.key, Number(e.target.value))}
                        />
                        <div className="hsb-ss-num-wrap is-compact">
                          <input
                            type="number"
                            className="hsb-ss-num-input"
                            data-testid={`song-setup-num-${row.key}`}
                            min={0}
                            max={10}
                            step={0.1}
                            value={Number.isFinite(val) ? val : ''}
                            onChange={(e) =>
                              update(row.key, e.target.value === '' ? Number.NaN : Number(e.target.value))
                            }
                          />
                        </div>
                      </div>
                    );
                  })}
                </div>
              </section>

              <section className="hsb-ss-section">
                <h3 className="hsb-ss-section-title">滑条参数</h3>
                <div className="hsb-ss-diff-list">
                  <div className="hsb-ss-diff-row" {...fieldHighlightProps('sliderMultiplier')}>
                    <div className="hsb-ss-diff-meta">
                      <span className="hsb-ss-metric-badge is-pink">SV</span>
                      <div className="hsb-ss-diff-text">
                        <strong>滑条基础倍率</strong>
                        <span>SliderMultiplier (0.4–3.6)</span>
                      </div>
                    </div>
                    <HsbSlider
                      size="compact"
                      className="hsb-ss-range"
                      min={0.4}
                      max={3.6}
                      step={0.05}
                      value={Number.isFinite(draft.sliderMultiplier) ? draft.sliderMultiplier : 1.4}
                      onChange={(e) => update('sliderMultiplier', Number(e.target.value))}
                    />
                    <div className="hsb-ss-num-wrap is-compact">
                      <input
                        type="number"
                        className="hsb-ss-num-input"
                        min={0.4}
                        max={3.6}
                        step={0.01}
                        value={Number.isFinite(draft.sliderMultiplier) ? draft.sliderMultiplier : ''}
                        onChange={(e) =>
                          update('sliderMultiplier', e.target.value === '' ? Number.NaN : Number(e.target.value))
                        }
                      />
                      <span className="hsb-ss-unit">x</span>
                    </div>
                  </div>

                  <div className="hsb-ss-diff-row is-tick-row" {...fieldHighlightProps('sliderTickRate')}>
                    <div className="hsb-ss-diff-meta">
                      <span className="hsb-ss-metric-badge is-violet">TK</span>
                      <div className="hsb-ss-diff-text">
                        <strong>滑条豆密度</strong>
                        <span>SliderTickRate (0.5–4)</span>
                      </div>
                    </div>
                    <div className="hsb-ss-seg-group" role="group" aria-label="滑条豆密度预设">
                      {TICK_RATE_CHOICES.map((rate) => {
                        const active = Math.abs(draft.sliderTickRate - rate) < 0.01;
                        return (
                          <button
                            key={rate}
                            type="button"
                            className="hsb-ss-seg-btn"
                            aria-pressed={active}
                            onClick={() => update('sliderTickRate', rate)}
                          >
                            {rate}x
                          </button>
                        );
                      })}
                    </div>
                    <div className="hsb-ss-num-wrap is-compact">
                      <input
                        type="number"
                        className="hsb-ss-num-input"
                        min={0.5}
                        max={8}
                        step={0.5}
                        value={Number.isFinite(draft.sliderTickRate) ? draft.sliderTickRate : ''}
                        onChange={(e) =>
                          update('sliderTickRate', e.target.value === '' ? Number.NaN : Number(e.target.value))
                        }
                      />
                      <span className="hsb-ss-unit">x</span>
                    </div>
                  </div>
                </div>
              </section>
            </>
          )}

          {tab === 'design' && (
            <>
              <section className="hsb-ss-section" {...fieldHighlightProps('comboColours')}>
                <div className="hsb-ss-section-head">
                  <h3 className="hsb-ss-section-title">
                    Combo 配色
                    <span className="hsb-ss-count-pill">{draft.comboColours.length} / 8</span>
                  </h3>
                  <button
                    type="button"
                    className="hsb-ss-mini-btn"
                    disabled={draft.comboColours.length >= 8}
                    onClick={addComboColour}
                  >
                    <Plus size={13} aria-hidden="true" />
                    <span>添加颜色</span>
                  </button>
                </div>

                <div className="hsb-ss-combo-grid">
                  {draft.comboColours.map((rgb, idx) => {
                    const hex = rgbToHex(rgb);
                    const light = isLightRgb(rgb);
                    return (
                      <div key={idx} className="hsb-ss-combo-orb-card">
                        {draft.comboColours.length > 1 && (
                          <button
                            type="button"
                            className="hsb-ss-orb-del"
                            aria-label={`移除 Combo${idx + 1}`}
                            onClick={() =>
                              update(
                                'comboColours',
                                draft.comboColours.filter((_, i) => i !== idx),
                              )
                            }
                          >
                            <X size={11} />
                          </button>
                        )}
                        <label
                          className="hsb-ss-combo-orb"
                          style={{
                            backgroundColor: hex,
                            color: light ? '#171526' : '#ffffff',
                            boxShadow: `0 6px 18px -6px ${hex}aa, inset 0 1px 0 rgba(255,255,255,0.28)`,
                          }}
                          title={`点击修改 Combo${idx + 1} 颜色`}
                        >
                          <span>{idx + 1}</span>
                          <input
                            type="color"
                            className="hsb-ss-orb-input"
                            aria-label={`Combo${idx + 1} 颜色`}
                            value={hex}
                            onChange={(e) => {
                              const parsed = hexToRgb(e.target.value);
                              if (!parsed) return;
                              const next = draft.comboColours.map((c, i) => (i === idx ? parsed : c));
                              update('comboColours', next);
                            }}
                          />
                        </label>
                        <span className="hsb-ss-combo-hex">{hex.toUpperCase()}</span>
                      </div>
                    );
                  })}
                </div>
              </section>

              <section className="hsb-ss-section">
                <h3 className="hsb-ss-section-title">滑条配色与实时预览</h3>
                <div className="hsb-ss-slider-preview" aria-label="滑条实时配色预览">
                  <div className="hsb-ss-preview-track">
                    <div
                      className="hsb-ss-preview-slider"
                      style={{
                        borderColor: sliderBorderColor,
                        backgroundColor: sliderBodyColor,
                      }}
                    >
                      <span
                        className="hsb-ss-preview-head"
                        style={{
                          backgroundColor: combo1Hex,
                          color: isLightRgb(combo1Rgb) ? '#171526' : '#ffffff',
                        }}
                      >
                        1
                      </span>
                      <span className="hsb-ss-preview-end" style={{ borderColor: sliderBorderColor }} />
                    </div>
                  </div>
                  <div className="hsb-ss-preview-tags">
                    <span>轨道：{draft.sliderTrackOverride ? rgbToHex(draft.sliderTrackOverride).toUpperCase() : '跟随 Combo 1'}</span>
                    <span>边框：{draft.sliderBorder ? rgbToHex(draft.sliderBorder).toUpperCase() : '默认纯白'}</span>
                  </div>
                </div>

                <div className="hsb-ss-color-toggles">
                  <div className="hsb-ss-color-toggle-card" data-enabled={draft.sliderTrackOverride !== null}>
                    <label className="hsb-ss-color-toggle-head">
                      <span className="hsb-ss-switch-text">
                        <strong>自定义滑条轨道色</strong>
                        <span>SliderTrackOverride</span>
                      </span>
                      <HsbSwitch checked={draft.sliderTrackOverride !== null} onCheckedChange={(enabled) => update('sliderTrackOverride', enabled ? [35, 33, 54] : null)} />
                    </label>
                    {draft.sliderTrackOverride && (
                      <div className="hsb-ss-swatch-row">
                        <label
                          className="hsb-ss-swatch-pill"
                          style={{ backgroundColor: rgbToHex(draft.sliderTrackOverride) }}
                          title="点击选择滑条轨道色"
                        >
                          <input
                            type="color"
                            className="hsb-ss-orb-input"
                            aria-label="滑条轨道颜色"
                            value={rgbToHex(draft.sliderTrackOverride)}
                            onChange={(e) => {
                              const rgb = hexToRgb(e.target.value);
                              if (rgb) update('sliderTrackOverride', rgb);
                            }}
                          />
                        </label>
                        <span className="hsb-ss-combo-hex">
                          {rgbToHex(draft.sliderTrackOverride).toUpperCase()}
                        </span>
                      </div>
                    )}
                  </div>

                  <div className="hsb-ss-color-toggle-card" data-enabled={draft.sliderBorder !== null}>
                    <label className="hsb-ss-color-toggle-head">
                      <span className="hsb-ss-switch-text">
                        <strong>自定义滑条边框色</strong>
                        <span>SliderBorder</span>
                      </span>
                      <HsbSwitch checked={draft.sliderBorder !== null} onCheckedChange={(enabled) => update('sliderBorder', enabled ? [255, 255, 255] : null)} />
                    </label>
                    {draft.sliderBorder && (
                      <div className="hsb-ss-swatch-row">
                        <label
                          className="hsb-ss-swatch-pill"
                          style={{ backgroundColor: rgbToHex(draft.sliderBorder) }}
                          title="点击选择滑条边框色"
                        >
                          <input
                            type="color"
                            className="hsb-ss-orb-input"
                            aria-label="滑条边框颜色"
                            value={rgbToHex(draft.sliderBorder)}
                            onChange={(e) => {
                              const rgb = hexToRgb(e.target.value);
                              if (rgb) update('sliderBorder', rgb);
                            }}
                          />
                        </label>
                        <span className="hsb-ss-combo-hex">
                          {rgbToHex(draft.sliderBorder).toUpperCase()}
                        </span>
                      </div>
                    )}
                  </div>
                </div>
              </section>

              <section className="hsb-ss-section">
                <h3 className="hsb-ss-section-title">背景图片（[Events] Background）</h3>
                <div className="hsb-ss-bg-layout">
                  <div className="hsb-ss-bg-thumb">
                    {bgPreviewUrl ? (
                      <img src={bgPreviewUrl} alt={draft.backgroundFilename} />
                    ) : (
                      <div className="hsb-ss-bg-empty">
                        <ImageIcon size={20} aria-hidden="true" />
                        <span>{draft.backgroundFilename ? '暂无预览' : '未设置背景'}</span>
                      </div>
                    )}
                  </div>
                  <div className="hsb-ss-bg-controls">
                    <AppSelect
                      className="hsb-ss-select"
                      value={draft.backgroundFilename || '__none__'}
                      onChange={(e) =>
                        update('backgroundFilename', e.target.value === '__none__' ? '' : e.target.value)
                      }
                    >
                      <option value="__none__">（不使用背景图片）</option>
                      {backgroundOptions.map((name) => (
                        <option key={name} value={name}>
                          {name}
                        </option>
                      ))}
                    </AppSelect>
                  </div>
                </div>
              </section>
            </>
          )}

        </div>

        {errorState && (
          <div className="hsb-ss-error-dock">
            {errorField ? (
              <button
                type="button"
                className="hsb-ss-error is-actionable"
                role="alert"
                data-testid="song-setup-error-jump"
                onClick={handleJumpToError}
              >
                <AlertCircle size={15} className="hsb-ss-error-icon" aria-hidden="true" />
                <span className="hsb-ss-error-msg">{errorState.message}</span>
                <span className="hsb-ss-error-cta">
                  <span>前往定位 · {errorTabLabel}</span>
                  <ArrowUpRight size={13} aria-hidden="true" />
                </span>
              </button>
            ) : (
              <div className="hsb-ss-error" role="alert">
                <AlertCircle size={15} className="hsb-ss-error-icon" aria-hidden="true" />
                <span className="hsb-ss-error-msg">{errorState.message}</span>
              </div>
            )}
          </div>
        )}

        <div className="hsb-song-setup-foot">
          <span className="hsb-ss-foot-hint">
            {props.mode === 'create' ? '新建难度将重置 BeatmapID 为 0' : ''}
          </span>
          <div className="hsb-ss-foot-actions">
            <button type="button" className="hsb-ss-btn" disabled={busy} onClick={props.onClose}>
              取消
            </button>
            <button
              type="button"
              className="hsb-ss-btn is-primary"
              disabled={busy}
              data-testid="song-setup-submit"
              onClick={() => void handleConfirm()}
            >
              {busy ? '处理中…' : props.mode === 'create' ? '创建并切换过去' : '保存设置'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

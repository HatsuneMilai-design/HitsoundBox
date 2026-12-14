import { HsbSlider } from '../../components/ui';
import * as React from 'react';
import { RotateCcw } from 'lucide-react';
import {
  MIDI_MIX_PARAM_BOUNDS,
  MIDI_MIX_PRESETS,
  MIDI_MIX_PRESET_LIST,
  RAW_MIDI_MIX,
  createMidiMixFromPreset,
  type MidiMixNumericParamKey,
  type MidiMixPresetId,
  type MidiSynthMix,
} from './midiMixer';

export interface MidiMixerPopoverProps {
  channelId: string;
  channelName: string;
  timbreLabel: string;
  mix: MidiSynthMix;
  onChange: (updater: (prev: MidiSynthMix) => MidiSynthMix) => void;
}

interface SliderSpec {
  key: MidiMixNumericParamKey;
  label: string;
  hint: string;
  scale?: 'log' | 'linear';
  format: (value: number) => string;
}

interface SliderGroupSpec {
  title: string;
  items: readonly SliderSpec[];
}

const SLIDER_GROUPS: readonly SliderGroupSpec[] = [
  {
    title: '包络塑形',
    items: [
      {
        key: 'attackMs',
        label: '起音柔化',
        hint: '削弱生硬敲击瞬态，往右调更像毡锤柔音钢琴',
        format: (v) => `${Math.round(v)} ms`,
      },
      {
        key: 'releaseMs',
        label: '延音释放',
        hint: '延长音符松开后的自然尾音过渡',
        format: (v) => `${Math.round(v)} ms`,
      },
    ],
  },
  {
    title: '音色频段',
    items: [
      {
        key: 'brightnessHz',
        label: '明亮度 (低通)',
        hint: '滚降刺耳高频泛音，让合成器退后半步融进伴奏',
        scale: 'log',
        format: (v) => (v >= 19800 ? '全通' : v >= 1000 ? `${(v / 1000).toFixed(1)} kHz` : `${Math.round(v)} Hz`),
      },
      {
        key: 'highPassHz',
        label: '去闷 (高通)',
        hint: '滤除过重低频轰鸣，避免和伴奏底鼓贝斯打架',
        scale: 'log',
        format: (v) => `${Math.round(v)} Hz`,
      },
      {
        key: 'warmthDb',
        label: '温暖度 (EQ)',
        hint: '正向增强低中频厚度并微削 3kHz 尖刺，负向更清瘦',
        format: (v) => `${v > 0.05 ? '+' : ''}${v.toFixed(1)} dB`,
      },
    ],
  },
  {
    title: '空间与动态',
    items: [
      {
        key: 'reverbMix',
        label: '空间混响',
        hint: '暗色调房混响，让干声和伴奏处在同一声场空间',
        format: (v) => `${Math.round(v * 100)}%`,
      },
      {
        key: 'reverbDecay',
        label: '混响衰减',
        hint: '调整空间残响持续时间（开启混响后生效）',
        format: (v) => `${v.toFixed(1)} s`,
      },
      {
        key: 'glueComp',
        label: '胶水压缩',
        hint: '柔和收敛和弦动态起伏，让声音更贴合稳定',
        format: (v) => `${Math.round(v * 100)}%`,
      },
    ],
  },
  {
    title: '声场与电平',
    items: [
      {
        key: 'stereoWidth',
        label: '立体声宽度',
        hint: '0% 为单声道居中，100% 原生，>100% 略微拓宽声场',
        format: (v) => `${Math.round(v * 100)}%`,
      },
      {
        key: 'pan',
        label: '声像定位',
        hint: '左右声道摆位（双击滑块快速居中）',
        format: (v) =>
          Math.abs(v) < 0.02 ? '中置' : v < 0 ? `L${Math.round(-v * 100)}` : `R${Math.round(v * 100)}`,
      },
      {
        key: 'gainDb',
        label: '通道电平',
        hint: '微调当前合成器与伴奏之间的音量比例',
        format: (v) => `${v > 0.05 ? '+' : ''}${v.toFixed(1)} dB`,
      },
    ],
  },
];

const LOG_STEPS = 1000;

function toSliderPosition(spec: SliderSpec, value: number): number {
  const bounds = MIDI_MIX_PARAM_BOUNDS[spec.key];
  if (spec.scale === 'log') {
    const ratio = Math.max(1e-6, value / bounds.min);
    const span = Math.max(1e-6, bounds.max / bounds.min);
    return Math.round((Math.log(ratio) / Math.log(span)) * LOG_STEPS);
  }
  return value;
}

function fromSliderPosition(spec: SliderSpec, pos: number): number {
  const bounds = MIDI_MIX_PARAM_BOUNDS[spec.key];
  if (spec.scale === 'log') {
    const t = Math.min(1, Math.max(0, pos / LOG_STEPS));
    const val = bounds.min * Math.pow(bounds.max / bounds.min, t);
    return Math.round(val / bounds.step) * bounds.step;
  }
  return Math.min(bounds.max, Math.max(bounds.min, pos));
}


export const MidiMixerPopover: React.FC<MidiMixerPopoverProps> = ({
  channelId,
  channelName,
  timbreLabel,
  mix,
  onChange,
}) => {
  const lastPresetByChannelRef = React.useRef<Record<string, Exclude<MidiMixPresetId, 'custom'>>>({});

  React.useEffect(() => {
    if (mix.preset !== 'custom') {
      lastPresetByChannelRef.current[channelId] = mix.preset;
    }
  }, [channelId, mix.preset]);

  const handleParamChange = (key: MidiMixNumericParamKey, value: number) => {
    onChange((prev) => ({
      ...prev,
      preset: 'custom',
      bypass: false,
      [key]: value,
    }));
  };

  const handleParamReset = (key: MidiMixNumericParamKey) => {
    const basePresetId =
      mix.preset !== 'custom' ? mix.preset : (lastPresetByChannelRef.current[channelId] ?? 'raw');
    const base = MIDI_MIX_PRESETS[basePresetId] ?? RAW_MIDI_MIX;
    const targetVal = base[key];
    onChange((prev) => ({
      ...prev,
      [key]: targetVal,
    }));
  };

  return (
    <div
      className="editor-midi-popover editor-midi-mixer-popover"
      data-testid="midi-mixer-popover"
      onWheel={(e) => e.stopPropagation()}
    >
      <div className="editor-midi-mixer-head">
        <div className="editor-midi-mixer-title-wrap">
          <span className="editor-midi-mixer-title">{channelName}</span>
          <span className="editor-midi-mixer-sub">{timbreLabel} · 混音台</span>
        </div>
        <div className="editor-midi-mixer-actions">
          <button
            type="button"
            className={`editor-midi-mixer-ab ${mix.bypass ? 'is-bypassed' : ''}`}
            aria-pressed={mix.bypass}
            data-testid="midi-mixer-bypass-btn"
            title={mix.bypass ? '当前为旁通原声（点击恢复混音效果）' : 'A/B 对比：点击临时旁通混音，试听原始干声'}
            onClick={() => onChange((prev) => ({ ...prev, bypass: !prev.bypass }))}
          >
            {mix.bypass ? '对比: 原声' : 'A/B 旁通'}
          </button>
          <button
            type="button"
            className="editor-midi-mixer-reset"
            data-testid="midi-mixer-reset-btn"
            title="全部重置为原始干声"
            onClick={() => onChange(() => createMidiMixFromPreset('raw'))}
          >
            <RotateCcw size={12} />
            <span>重置</span>
          </button>
        </div>
      </div>

      <div>
        <div className="editor-midi-popover-label" style={{ marginBottom: 5 }}>
          混音预设 {mix.preset === 'custom' ? '· 已自定义' : ''}
        </div>
        <div className="editor-midi-mixer-presets">
          {MIDI_MIX_PRESET_LIST.map((preset) => {
            const active = mix.preset === preset.id;
            return (
              <button
                key={preset.id}
                type="button"
                className={`editor-midi-mixer-preset-btn ${active ? 'is-active' : ''}`}
                title={preset.hint}
                onClick={() => {
                  lastPresetByChannelRef.current[channelId] = preset.id;
                  onChange(() => createMidiMixFromPreset(preset.id));
                }}
              >
                {preset.label}
              </button>
            );
          })}
        </div>
      </div>

      {mix.bypass && (
        <div className="editor-midi-mixer-bypass-banner">
          已开启 A/B 原声旁通，当前试听与导出均为未处理干声
        </div>
      )}

      <div className={`editor-midi-mixer-groups ${mix.bypass ? 'is-bypassed' : ''}`}>
        {SLIDER_GROUPS.map((group) => (
          <div key={group.title} className="editor-midi-mixer-group">
            <div className="editor-midi-mixer-group-title">{group.title}</div>
            <div className="editor-midi-mixer-sliders">
              {group.items.map((spec) => {
                const bounds = MIDI_MIX_PARAM_BOUNDS[spec.key];
                const rawVal = mix[spec.key];
                const sliderVal = toSliderPosition(spec, rawVal);
                return (
                  <label
                    key={spec.key}
                    className="editor-midi-mixer-row"
                    title={`${spec.hint}（双击滑块复位）`}
                  >
                    <div className="editor-midi-mixer-row-head">
                      <span className="editor-midi-mixer-row-label">{spec.label}</span>
                      <span className="editor-midi-mixer-row-val">{spec.format(rawVal)}</span>
                    </div>
                    <HsbSlider
                      size="compact"
                      className="editor-midi-mixer-slider"
                      min={spec.scale === 'log' ? 0 : bounds.min}
                      max={spec.scale === 'log' ? LOG_STEPS : bounds.max}
                      step={spec.scale === 'log' ? 1 : bounds.step}
                      value={sliderVal}
                      aria-label={spec.label}
                      onKeyDown={(event) => {
                        if (spec.scale !== 'log') return;
                        const up = event.key === 'ArrowUp' || event.key === 'ArrowRight';
                        if (!up && event.key !== 'ArrowDown' && event.key !== 'ArrowLeft') return;
                        event.preventDefault();
                        event.stopPropagation();
                        const next = rawVal + (up ? bounds.step : -bounds.step);
                        handleParamChange(spec.key, Math.max(bounds.min, Math.min(bounds.max, next)));
                      }}
                      onChange={(e) => {
                        const next = fromSliderPosition(spec, Number(e.target.value));
                        handleParamChange(spec.key, next);
                      }}
                      onDoubleClick={(e) => {
                        e.preventDefault();
                        handleParamReset(spec.key);
                      }}
                    />
                  </label>
                );
              })}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
};

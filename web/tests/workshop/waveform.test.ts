import type { ReactElement, ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { DEFAULT_PATCH } from '@/workshop/model';
import type { CollectionInput } from '@/workshop/combination';
import { TrackWaveform } from '@/workshop/TrackWaveform';
import { trackWaveformKey, type TrackWaveformState } from '@/workshop/waveform';

const h = vi.hoisted(() => ({ cursor: 0, values: [] as unknown[], refs: [] as { current: unknown }[], refCursor: 0, effectCursor: 0,
  effects: [] as { deps?: readonly unknown[]; cleanup?: () => void }[], pending: [] as (() => void)[], render: vi.fn() }));
vi.mock('@shared/workshop/combination', async original => ({ ...await original<typeof import('@shared/workshop/combination')>(), renderTrack: h.render }));
vi.mock('react', async original => ({ ...await original<typeof import('react')>(),
  useState: (initial: unknown) => { const i = h.cursor++; if (!(i in h.values)) h.values[i] = typeof initial === 'function' ? (initial as () => unknown)() : initial;
    return [h.values[i], (value: unknown) => { h.values[i] = typeof value === 'function' ? (value as (old: unknown) => unknown)(h.values[i]) : value; }]; },
  useRef: (initial: unknown) => h.refs[h.refCursor++] ??= { current: initial },
  useMemo: (factory: () => unknown) => factory(),
  useEffect: (effect: () => void | (() => void), deps?: readonly unknown[]) => { const i = h.effectCursor++, old = h.effects[i];
    if (deps && old?.deps && deps.length === old.deps.length && deps.every((v, j) => Object.is(v, old.deps![j]))) return;
    h.pending.push(() => { old?.cleanup?.(); const cleanup = effect(); h.effects[i] = { deps, cleanup: typeof cleanup === 'function' ? cleanup : undefined }; }); },
}));
const input = (): CollectionInput => ({ id: 'a', patch: structuredClone(DEFAULT_PATCH), sample: null, asset: null, note: 60, gain: 1, included: true });
const buffer = (values = [0, .6, -.4, 0]) => ({ numberOfChannels: 1, length: values.length, sampleRate: 44100, duration: values.length / 44100, getChannelData: () => new Float32Array(values) }) as AudioBuffer;
function view(value: CollectionInput, active = false, onState?: (state: TrackWaveformState) => void): ReactElement {
  h.cursor = h.refCursor = h.effectCursor = 0;
  const tree = TrackWaveform({ input: value, active, onState }); h.pending.splice(0).forEach(effect => effect()); return tree;
}
const tick = async () => { await vi.advanceTimersByTimeAsync(150); for (let i = 0; i < 30; i++) await Promise.resolve(); };
function flatten(value: ReactNode): ReactElement<Record<string, unknown>>[] {
  if (Array.isArray(value)) return value.flatMap(flatten);
  if (!value || typeof value !== 'object' || !('props' in value)) return [];
  const node = value as ReactElement<Record<string, unknown>>; return [node, ...flatten(node.props.children as ReactNode)];
}
const waveProps = (node: ReactElement) => flatten(node).find(element => 'summary' in element.props && 'pending' in element.props)!.props;
beforeEach(() => { vi.useFakeTimers(); h.cursor = h.refCursor = h.effectCursor = 0; h.values = []; h.refs = []; h.effects = []; h.pending = []; h.render.mockReset().mockImplementation(async () => buffer()); });
afterEach(() => { h.effects.forEach(effect => effect.cleanup?.()); vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('卡片波形只随声音变化重算', () => {
  it('切换选中状态不卸载波形或重新渲染，峰值摘要和元数据立即复用', async () => {
    const sound = input(), onState = vi.fn(); view(sound, false, onState); await tick();
    const first = waveProps(view(sound, false, onState)); expect(first.pending).toBe(false);
    for (const active of [true, false, true, false, true]) { const current = waveProps(view({ ...sound }, active, onState)); expect(current.summary).toBe(first.summary); expect(current.pending).toBe(false); }
    await tick(); expect(h.render).toHaveBeenCalledTimes(1);
    expect(onState).toHaveBeenLastCalledWith(expect.objectContaining({ pending: false, error: '', summary: expect.objectContaining({ peak: expect.closeTo(.6), sampleRate: 44100 }) }));
    expect(JSON.stringify(first.summary)).not.toContain('getChannelData');
  });
  it('改名称、组合偏移和参与勾选不改变波形，音量、音高、声像和效果改变才失效', async () => {
    let sound = input(); view(sound); await tick(); const summary = waveProps(view(sound)).summary;
    sound = { ...sound, patch: { ...sound.patch, name: '重命名', offset: 2 }, included: false }; expect(waveProps(view(sound)).summary).toBe(summary); await tick(); expect(h.render).toHaveBeenCalledTimes(1);
    for (const change of [() => { sound = { ...sound, gain: .5 }; }, () => { sound = { ...sound, note: 64 }; }, () => { sound = { ...sound, patch: { ...sound.patch, pan: -.5 } }; }, () => { sound = { ...sound, patch: { ...sound.patch, effects: sound.patch.effects.map((e, i) => i === 0 ? { ...e, enabled: true } : e) } }; }]) {
      change(); expect(waveProps(view(sound)).pending).toBe(true); await tick(); expect(waveProps(view(sound)).pending).toBe(false);
    }
    expect(h.render).toHaveBeenCalledTimes(5);
  });
  it('同长度素材替换仍有不同键，参数内容相同的副本不会靠名称误命中', () => {
    const a = input(), b = { ...a, sample: buffer() }, c = { ...b, sample: buffer() };
    expect(trackWaveformKey(b)).not.toBe(trackWaveformKey(c)); expect(trackWaveformKey(a)).not.toBe(trackWaveformKey({ ...a, id: 'copy' }));
    expect(trackWaveformKey(b)).toBe(trackWaveformKey({ ...b, patch: { ...b.patch, name: '改名', offset: 1 } }));
  });
  it('旧素材迟到结果不能写回，当前波形重试仍可恢复', async () => {
    let resolve!: (value: AudioBuffer) => void;
    h.render.mockImplementationOnce(() => new Promise<AudioBuffer>(yes => { resolve = yes; }));
    const old = input(), fresh = { ...old, note: 72 }; view(old, true); await tick(); view(fresh, true); resolve(buffer([.9])); await tick();
    const result = waveProps(view(fresh, true)); expect(result.pending).toBe(false); expect(result.summary).toMatchObject({ peak: expect.closeTo(.6) }); expect(h.render).toHaveBeenCalledTimes(2);
    const broken = { ...fresh, note: 73 }; h.render.mockRejectedValueOnce(new Error('controlled render failure')); view(broken, true); await tick(); const failed = view(broken, true);
    const retry = flatten(failed).find(element => element.type === 'button')!; (retry.props.onClick as (event: { stopPropagation(): void }) => void)({ stopPropagation() {} });
    view(broken, true); await tick(); expect(waveProps(view(broken, true)).pending).toBe(false);
  });
  it('页面所有卡片使用常驻同一波形组件，不在切卡时清空或主动重算成品PCM', () => {
    const page = readFileSync('src/pages/WorkshopPage.tsx', 'utf8');
    expect(page).not.toContain('isCurrent ? <Waveform'); expect(page).not.toContain('setWave({ buffer: null'); expect(page).not.toContain('void engine.renderNote(selected)');
    expect(page).toContain('<TrackWaveform');
  });
});

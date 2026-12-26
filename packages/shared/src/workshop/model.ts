// 工坊配方只含参数，不执行脚本，不引用外部音频。与谱面模型、时钟及云保存独立。
import { isStableTarget } from './stableTargets';

export type Wave = 'sine' | 'triangle' | 'square' | 'sawtooth' | 'noise';
export interface Layer { wave: Wave; level: number; tune: number }
export type EffectKind = 'filter' | 'eq' | 'distortion' | 'crusher' | 'delay' | 'reverb';
export interface Effect { kind: EffectKind; enabled: boolean; a: number; b: number; mix: number }
export interface SequencePulse { at: number; length: number; tune: number; gain: number }
export interface Patch {
  version: 1;
  /** 可选扩展保持旧v1配方逐字段往返；只对合成声源使用循环／序列。 */
  target?: string;
  presetBank?: 'glass' | 'wood' | 'chip';
  loop?: boolean;
  sequence?: SequencePulse[];
  /** 每组音效的输出音量；旧配方缺省为 1，不强行添加字段。 */
  gain?: number;
  /** 仅组合中的起始位置，单位秒；单独试听／导出始终从本音效开头播放。 */
  offset?: number;
  /** 输出立体声声像，-1 左、0 原始中央、1 右。 */
  pan?: number;
  name: string;
  mode: 'synth' | 'sample';
  note: number;
  root: number;
  tune: number;
  fine: number;
  pitchMode: 'resample' | 'stretch';
  duration: number;
  attack: number;
  decay: number;
  sustain: number;
  release: number;
  sweep: number;
  start: number;
  end: number;
  layers: Layer[];
  effects: Effect[];
}
export const EFFECTS: Record<EffectKind, { name: string; a: [string, number, number, number, string]; b?: [string, number, number, number, string]; wet: boolean }> = {
  filter: { name: '低通滤波', a: ['截止频率', 80, 20000, 10, 'Hz'], b: ['共振', .1, 12, .1, ''], wet: false },
  eq: { name: '均衡', a: ['低频', -18, 18, .5, 'dB'], b: ['高频', -18, 18, .5, 'dB'], wet: false },
  distortion: { name: '失真', a: ['驱动', 0, 100, 1, '%'], wet: true },
  crusher: { name: '位深破坏', a: ['位深', 4, 16, 1, 'bit'], wet: true },
  delay: { name: '延迟', a: ['间隔', .03, .7, .01, 's'], b: ['反馈', 0, .65, .01, ''], wet: true },
  reverb: { name: '混响', a: ['尾音', .1, 3, .05, 's'], wet: true },
};
export const DEFAULT_PATCH: Patch = {
  version: 1, name: '未命名音效', mode: 'synth', note: 60, root: 60, tune: 0, fine: 0,
  pitchMode: 'resample', duration: .18, attack: .002, decay: .08, sustain: .12, release: .06,
  sweep: 12, start: 0, end: 1,
  layers: [{ wave: 'sine', level: .7, tune: 12 }, { wave: 'triangle', level: .22, tune: 24 }, { wave: 'noise', level: .08, tune: 0 }],
  effects: [
    { kind: 'filter', enabled: false, a: 8000, b: .7, mix: 1 },
    { kind: 'eq', enabled: false, a: 0, b: 0, mix: 1 },
    { kind: 'distortion', enabled: false, a: 20, b: 0, mix: .3 },
    { kind: 'crusher', enabled: false, a: 8, b: 0, mix: .5 },
    { kind: 'delay', enabled: false, a: .16, b: .3, mix: .2 },
    { kind: 'reverb', enabled: false, a: .8, b: 0, mix: .2 },
  ],
};
export const midiFrequency = (note: number): number => 440 * 2 ** ((note - 69) / 12);
export const MAX_TRACK_OFFSET = 10;
export const noteName = (note: number): string => `${['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B'][((note % 12) + 12) % 12]}${Math.floor(note / 12) - 1}`;
export const pitchRatio = (note: number, root: number, tune: number, fine: number): number => 2 ** ((note - root + tune + fine / 100) / 12);
export function effectTail(effects: readonly Effect[]): number {
  return effects.reduce((sum, e) => {
    if (!e.enabled || e.mix === 0) return sum;
    if (e.kind === 'reverb') return sum + e.a;
    if (e.kind === 'delay') return sum + e.a * (e.b > 0 ? Math.ceil(Math.log(.001) / Math.log(e.b)) + 1 : 1);
    return sum;
  }, 0);
}

/** 读取本机／导入JSON时重新构造白名单对象，拒绝不完整、无效或过大的配方。 */
export function parseRecipe(text: string): Patch {
  if (text.length > 65536) throw new Error('配方文件不能超过 64 KiB');
  const p = JSON.parse(text) as Partial<Patch>;
  const bad = (): never => { throw new Error('配方格式无效，或参数超出支持范围'); };
  const num = (v: unknown, min: number, max: number, integer = false): number => typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max && (!integer || Number.isInteger(v)) ? v : bad();
  if (!p || p.version !== 1 || typeof p.name !== 'string' || p.name.length > 80 || !['synth', 'sample'].includes(p.mode!) || !['resample', 'stretch'].includes(p.pitchMode!)) return bad();
  if (!Array.isArray(p.layers) || p.layers.length !== 3 || !Array.isArray(p.effects) || p.effects.length !== 6) return bad();
  const layers = p.layers.map(l => {
    if (!l || !['sine', 'triangle', 'square', 'sawtooth', 'noise'].includes(l.wave)) return bad();
    return { wave: l.wave, level: num(l.level, 0, 1), tune: num(l.tune, -36, 36) };
  });
  const kinds = new Set<EffectKind>();
  const effects = p.effects.map(e => {
    if (!e || !Object.hasOwn(EFFECTS, e.kind) || typeof e.enabled !== 'boolean' || kinds.has(e.kind)) return bad();
    kinds.add(e.kind);
    const schema = EFFECTS[e.kind];
    return { kind: e.kind, enabled: e.enabled, a: num(e.a, schema.a[1], schema.a[2]), b: schema.b ? num(e.b, schema.b[1], schema.b[2]) : 0, mix: num(e.mix, 0, 1) };
  });
  const extra: Pick<Patch, 'target' | 'presetBank' | 'loop' | 'sequence' | 'gain' | 'offset' | 'pan'> = {};
  if (p.gain !== undefined) extra.gain = num(p.gain, 0, 2);
  if (p.offset !== undefined) extra.offset = num(p.offset, 0, MAX_TRACK_OFFSET);
  if (p.pan !== undefined) extra.pan = num(p.pan, -1, 1);
  if (p.target !== undefined) { if (!isStableTarget(p.target)) return bad(); extra.target = p.target; }
  if (p.presetBank !== undefined) { if (!['glass', 'wood', 'chip'].includes(p.presetBank)) return bad(); extra.presetBank = p.presetBank; }
  if (p.loop !== undefined) { if (typeof p.loop !== 'boolean') return bad(); extra.loop = p.loop; }
  if (p.sequence !== undefined) {
    if (!Array.isArray(p.sequence) || !p.sequence.length || p.sequence.length > 16 || p.loop) return bad();
    extra.sequence = p.sequence.map(pulse => {
      if (!pulse) return bad();
      const at = num(pulse.at, 0, .999), length = num(pulse.length, .001, 1);
      if (at + length > 1.000001) return bad();
      return { at, length, tune: num(pulse.tune, -36, 36), gain: num(pulse.gain, 0, 1) };
    });
  }
  const start = num(p.start, 0, 30), end = num(p.end, .001, 30);
  if (end <= start) return bad();
  return { version: 1, ...extra, name: p.name, mode: p.mode!, pitchMode: p.pitchMode!,
    note: num(p.note, 0, 127, true), root: num(p.root, 0, 127, true), tune: num(p.tune, -24, 24), fine: num(p.fine, -100, 100),
    duration: num(p.duration, .03, 3), attack: num(p.attack, .001, .5), decay: num(p.decay, .005, 1), sustain: num(p.sustain, 0, 1), release: num(p.release, .005, 1), sweep: num(p.sweep, -36, 36),
    start, end, layers, effects };
}

export interface PatchHistory { present: Patch; past: Patch[]; future: Patch[]; gesture: Patch | null }
export type HistoryAction = { type: 'set' | 'load'; patch: Patch } | { type: 'begin' | 'end' | 'cancel' | 'undo' | 'redo' };
export const newHistory = (present: Patch): PatchHistory => ({ present, past: [], future: [], gesture: null });
const same = (a: Patch, b: Patch) => JSON.stringify(a) === JSON.stringify(b);
export function historyReducer(h: PatchHistory, a: HistoryAction): PatchHistory {
  if (a.type === 'load') return newHistory(a.patch);
  if (a.type === 'begin') return h.gesture ? h : { ...h, gesture: h.present };
  if (a.type === 'cancel') return h.gesture ? { ...h, present: h.gesture, gesture: null } : h;
  if (a.type === 'end') return h.gesture ? { ...h, past: same(h.present, h.gesture) ? h.past : [...h.past, h.gesture].slice(-50), future: same(h.present, h.gesture) ? h.future : [], gesture: null } : h;
  if (h.gesture && (a.type === 'undo' || a.type === 'redo')) return historyReducer(historyReducer(h, { type: 'end' }), a);
  if (a.type === 'undo') return h.past.length ? { present: h.past.at(-1)!, past: h.past.slice(0, -1), future: [h.present, ...h.future], gesture: null } : h;
  if (a.type === 'redo') return h.future.length ? { present: h.future[0], past: [...h.past, h.present].slice(-50), future: h.future.slice(1), gesture: null } : h;
  if (a.type === 'set') return same(h.present, a.patch) ? h : { ...h, present: a.patch, past: h.gesture ? h.past : [...h.past, h.present].slice(-50), future: h.gesture ? h.future : [] };
  return h;
}

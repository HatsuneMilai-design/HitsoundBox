// 谱面音效文件（自定义音效）的 ppy 命名与查找规则（2026-10-08 自定义音效重做 阶段 1）。
//
// osu! 谱面自定义音效 = 谱面目录里按约定命名的文件：`{bank}-{name}{序号}.wav`——
// 序号 1 不带后缀（soft-hitclap.wav），≥2 带数字（soft-hitclap2.wav）。播放时按
// 物件 / 绿线的序号（customIndex）查找。2026-10-13 用户确认各序号独立：
// - 序号 0：不用谱面音效，直接默认（皮肤）音效；
// - 序号 1：`{bank}-{name}` → `{name}`，都没有再用默认；
// - 序号 N≥2：只查 `{bank}-{name}N`，没有 / 来源不可用直接默认，不借用序号 1。
// 查找键 = 小写文件名去目录与扩展名（ppy 查找名不含扩展名）。

import type { SampleSetName } from '../beatmap/types';

/** 谱面可自定义的带 bank 子音效（hit 四种 + 滑条三种）。 */
export const BEATMAP_SAMPLE_NAMES = [
  'hitnormal',
  'hitwhistle',
  'hitfinish',
  'hitclap',
  'slidertick',
  'sliderslide',
  'sliderwhistle',
] as const;

export type BeatmapSampleName = (typeof BEATMAP_SAMPLE_NAMES)[number];

const BANKS: readonly SampleSetName[] = ['normal', 'soft', 'drum'];

/** 自动命名：序号 1 不带后缀，≥2 带数字。 */
export function sampleFileKey(bank: SampleSetName, name: string, index: number): string {
  return index >= 2 ? `${bank}-${name}${index}` : `${bank}-${name}`;
}

/** 文件名 → 查找键（小写、去目录与扩展名）。 */
export function sampleFileKeyOf(filename: string): string {
  const base = filename.split(/[\\/]/).pop() ?? filename;
  const dot = base.lastIndexOf('.');
  return (dot > 0 ? base.slice(0, dot) : base).toLowerCase();
}

/**
 * 识别谱面音效文件：合法 `{bank}-{name}{序号}` → 三元组；ppy 永远查不到的名字
 * （后缀 0/1、前导 0、未知组或子音效、无 bank）→ null。
 */
export function parseSampleFileKey(key: string): { bank: SampleSetName; name: BeatmapSampleName; index: number } | null {
  const m = /^([a-z]+)-([a-z]+?)([1-9]\d*)?$/.exec(key);
  if (!m) return null;
  const bank = m[1] as SampleSetName;
  const name = m[2] as BeatmapSampleName;
  if (!BANKS.includes(bank) || !(BEATMAP_SAMPLE_NAMES as readonly string[]).includes(name)) return null;
  if (m[3] === undefined) return { bank, name, index: 1 };
  const index = Number(m[3]);
  return index >= 2 ? { bank, name, index } : null;
}

/** 各序号独立查找（序号 0 → 空；只有序号 1 使用无后缀 / 无组名文件）。 */
export function sampleLookupKeys(bank: SampleSetName, name: string, customIndex: number): string[] {
  if (customIndex <= 0) return [];
  return customIndex >= 2 ? [sampleFileKey(bank, name, customIndex)] : [sampleFileKey(bank, name, 1), name];
}

/** [Events] 中的 Sample / 5 事件，带引号的文件名可包含逗号。 */
export function storyboardSampleFilename(line: string): string | undefined {
  const match = /^\s*(?:Sample|5)\s*,[^,]*,[^,]*,\s*(?:"([^"]*)"|([^",]*))/i.exec(line);
  return (match?.[1] ?? match?.[2])?.trim() || undefined;
}

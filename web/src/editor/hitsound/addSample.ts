// 拖入音效加入谱面音效组的纯逻辑（2026-10-08 自定义音效重做 阶段 3）：
// - 默认序号 = 该组该子音效第一个空位（从 1 起递进：soft-hitclap → soft-hitclap2 → …）；
// - 已用序号快捷项（谱面里已有的序号）；
// - 自动命名预览 {key}.{条目扩展名}（导出时就是这个名字，见 export/oszExport）；
// - 加入命令：SetSampleFileCommand（同名已存在 = 替换，撤销恢复原文件）；
// - 左侧音效库 → 编辑区的拖拽数据（自定义 MIME，JSON 编解码）。

import type { BeatmapSampleSource, EditorBeatmapData, SampleSetName } from '../beatmap/types';
import { SetSampleFileCommand, type EditorCommand } from '../history/commands';
import { parseSampleFileKey, sampleFileKey, sampleFileKeyOf, type BeatmapSampleName } from './beatmapSamples';

export { SOUND_ENTRY_DRAG_TYPE, encodeSoundEntryDrag, decodeSoundEntryDrag, type SoundEntryDragPayload } from '@shared/lib/soundEntryDrag';

/**
 * 按拖入文件名预填组与子音效（浮窗里可改）：本身是谱面音效名 → 直接取；否则按关键词猜
 * （slider-whistle / slide / tick / whistle / finish·crash·cymbal / clap·snare，其余 hitnormal），
 * 组取名字里的 soft / drum / normal，否则 normal。
 */
export function guessSampleTarget(entryName: string): { bank: SampleSetName; name: BeatmapSampleName } {
  const stem = sampleFileKeyOf(entryName);
  const parsed = parseSampleFileKey(stem);
  if (parsed) return { bank: parsed.bank, name: parsed.name };
  const has = (re: RegExp) => re.test(stem);
  const name: BeatmapSampleName = has(/slider[-_ ]?whistle/)
    ? 'sliderwhistle'
    : has(/slide/)
      ? 'sliderslide'
      : has(/tick/)
        ? 'slidertick'
        : has(/whistle/)
          ? 'hitwhistle'
          : has(/finish|crash|cymbal/)
            ? 'hitfinish'
            : has(/clap|snare/)
              ? 'hitclap'
              : 'hitnormal';
  const bank: SampleSetName = has(/soft/) ? 'soft' : has(/drum/) ? 'drum' : 'normal';
  return { bank, name };
}

/** 默认序号：该组该子音效第一个空位（≥1）。 */
export function suggestSampleIndex(files: EditorBeatmapData['sampleFiles'], bank: SampleSetName, name: string): number {
  let index = 1;
  while (files[sampleFileKey(bank, name, index)] !== undefined) index++;
  return index;
}

/** 谱面里已有的序号（升序去重；只收合法谱面音效名）。 */
export function usedSampleIndices(files: EditorBeatmapData['sampleFiles']): number[] {
  const set = new Set<number>();
  for (const key of Object.keys(files)) {
    const parsed = parseSampleFileKey(key);
    if (parsed) set.add(parsed.index);
  }
  return [...set].sort((a, b) => a - b);
}

/** 音效库条目路径的扩展名（含点，小写；无扩展名 → .wav）。 */
export function entryKeyExtension(entryKey: string): string {
  const path = entryKey.slice(entryKey.indexOf('|') + 1);
  const base = path.split('/').pop() ?? path;
  const dot = base.lastIndexOf('.');
  return dot > 0 ? base.slice(dot).toLowerCase() : '.wav';
}

/** 自动命名预览（导出 .osz 内的文件名）。 */
export function previewSampleFileName(bank: SampleSetName, name: string, index: number, entryKey: string): string {
  return `${sampleFileKey(bank, name, index)}${entryKeyExtension(entryKey)}`;
}

/** 加入谱面音效组：返回查找键、被替换的原来源（无 → null）与命令批（一步撤销）。 */
export function addSampleFileOps(
  data: EditorBeatmapData,
  bank: SampleSetName,
  name: string,
  index: number,
  entryKey: string,
): { key: string; replaces: BeatmapSampleSource | null; ops: EditorCommand[] } {
  const key = sampleFileKey(bank, name, index);
  const replaces = data.sampleFiles[key] ?? null;
  return { key, replaces, ops: [new SetSampleFileCommand(key, replaces, { kind: 'library', entryKey })] };
}

/** 本机文件（.wav/.ogg/.mp3）加入谱面音效组：字节由调用方写入工程资产。 */
export function addEmbeddedSampleFileOps(
  data: EditorBeatmapData,
  bank: SampleSetName,
  name: string,
  index: number,
  filename: string,
): { key: string; replaces: BeatmapSampleSource | null; ops: EditorCommand[] } {
  const key = sampleFileKey(bank, name, index);
  const replaces = data.sampleFiles[key] ?? null;
  return { key, replaces, ops: [new SetSampleFileCommand(key, replaces, { kind: 'embedded', filename })] };
}

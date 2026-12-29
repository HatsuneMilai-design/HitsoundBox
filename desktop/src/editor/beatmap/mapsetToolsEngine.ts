import {
  applySharedMetadataPatch,
  clampAudioLeadIn,
  clampCountdown,
  clampPreviewTime,
  clampRgbTuple,
  clampSampleVolume,
  clampStackLeniency,
  sanitizeOsuSingleLine,
} from './songSetup';
import { compareTimingPoints, ControlPoints, ensureTimingPointId } from './controlPoints';
import type { DifficultySet, StoredDifficulty } from './difficultySet';
import type { EditorBeatmap } from './editorBeatmap';
import type {
  BeatmapMetadata,
  EditorBeatmapData,
  GeneralSettings,
  HitObject,
  HitSample,
  HitSoundFlags,
  SampleBankPair,
  TimingPointRow,
} from './types';
import { clamp } from '../core/difficulty';
import { osuExportFilename } from '../export/osuWriter';
import {
  AddTimingPointCommand,
  RemoveTimingPointCommand,
  SetBackgroundCommand,
  SetColoursCommand,
  SetGeneralSettingsCommand,
  SetHitSampleCommand,
  SetHitSoundCommand,
  SetMetadataFieldCommand,
  SetSliderEdgeSetsCommand,
  SetSliderEdgeSoundCommand,
  UpdateTimingPointCommand,
  type EditorCommand,
} from '../history/commands';
import type { EditorHistory } from '../history/history';
import { defaultHitSound } from '../objects/hitObject';
import type { ProjectAssetStore } from '../persistence/localStore';
import { SetSliderGeometryCommand } from '../playfield/geometryEditing';
import { MoveObjectTimesCommand } from '../timeline/objectTimeDrag';
import { planSnapAlignment } from './snapInspector';
import type {
  MapsetToolsAffectedDiff,
  MapsetToolsApplyResult,
  MapsetToolsOperation,
  MapsetToolsPreview,
  MapsetToolsProposal,
  MapsetToolsRollbackToken,
  MapsetToolsTargetDiffs,
  MapsetToolsGeneralSyncField,
  MapsetToolsMetadataSyncField,
  MapsetToolsObjectSelector,
  MapsetToolsRgbTuple,
} from './mapsetToolsTypes';

const FORBIDDEN_KEYS = new Set([
  '__proto__',
  'constructor',
  'prototype',
  '__definegetter__',
  '__definesetter__',
  '__lookupgetter__',
  '__lookupsetter__',
]);

const GENERAL_FIELD_TO_OSU_KEY: Record<MapsetToolsGeneralSyncField, string> = {
  audioLeadIn: 'AudioLeadIn',
  previewTime: 'PreviewTime',
  stackLeniency: 'StackLeniency',
  sampleSet: 'SampleSet',
  sampleVolume: 'SampleVolume',
  countdown: 'Countdown',
  letterboxInBreaks: 'LetterboxInBreaks',
  widescreenStoryboard: 'WidescreenStoryboard',
  epilepsyWarning: 'EpilepsyWarning',
  samplesMatchPlaybackRate: 'SamplesMatchPlaybackRate',
};

const METADATA_FIELD_TO_OSU_KEY: Record<MapsetToolsMetadataSyncField, string> = {
  title: 'Title',
  titleUnicode: 'TitleUnicode',
  artist: 'Artist',
  artistUnicode: 'ArtistUnicode',
  creator: 'Creator',
  source: 'Source',
  tags: 'Tags',
};

function formatGeneralKeyForRaw(field: MapsetToolsGeneralSyncField, value: unknown): string {
  if (field === 'sampleSet') {
    const s = String(value ?? 'normal').toLowerCase();
    return s === 'soft' ? 'Soft' : s === 'drum' ? 'Drum' : 'Normal';
  }
  if (
    field === 'letterboxInBreaks' ||
    field === 'widescreenStoryboard' ||
    field === 'epilepsyWarning' ||
    field === 'samplesMatchPlaybackRate'
  ) {
    return value ? '1' : '0';
  }
  return String(value ?? '');
}

export interface RawOsuPatch {
  general?: Record<string, string>;
  metadata?: Record<string, string>;
  colours?: {
    combo?: MapsetToolsRgbTuple[];
    sliderTrackOverride?: MapsetToolsRgbTuple | null;
    sliderBorder?: MapsetToolsRgbTuple | null;
  };
  backgroundFilename?: string;
}

/** 安全修补未解析的 .osu 原文（保留 BOM、行尾、非目标区段与原有注释/未知键）。 */
export function patchRawOsuText(rawText: string, patch: RawOsuPatch): string {
  const hasBom = rawText.startsWith('\uFEFF');
  const body = hasBom ? rawText.slice(1) : rawText;
  const eol = body.includes('\r\n') ? '\r\n' : '\n';
  const lines = body.split(/\r?\n/);

  const applySectionKeyValues = (sectionName: string, updates: Record<string, string>, insertBeforeNames: string[]) => {
    const entries = Object.entries(updates).filter(([k]) => !FORBIDDEN_KEYS.has(k.toLowerCase()));
    if (entries.length === 0) return;

    const headerRe = new RegExp(`^\\s*\\[${sectionName}\\]\\s*$`, 'i');
    const secStart = lines.findIndex((l) => headerRe.test(l));
    if (secStart < 0) {
      let insertAt = lines.length;
      for (const target of insertBeforeNames) {
        const idx = lines.findIndex((l) => new RegExp(`^\\s*\\[${target}\\]\\s*$`, 'i').test(l));
        if (idx >= 0) {
          insertAt = idx;
          break;
        }
      }
      const block = [`[${sectionName}]`, ...entries.map(([k, v]) => `${k}: ${sanitizeOsuSingleLine(v, 1000)}`), ''];
      lines.splice(insertAt, 0, ...block);
      return;
    }

    let secEnd = lines.length;
    for (let i = secStart + 1; i < lines.length; i++) {
      if (/^\s*\[[^\]]+\]\s*$/.test(lines[i])) {
        secEnd = i;
        break;
      }
    }

    const pending = new Map(entries.map(([k, v]) => [k.toLowerCase(), { key: k, value: sanitizeOsuSingleLine(v, 1000) }]));
    for (let i = secStart + 1; i < secEnd; i++) {
      const trimmed = lines[i].trim();
      if (!trimmed || trimmed.startsWith('//')) continue;
      const colon = lines[i].indexOf(':');
      if (colon <= 0) continue;
      const rawKey = lines[i].slice(0, colon).trim();
      const lowerKey = rawKey.toLowerCase();
      const found = pending.get(lowerKey);
      if (found) {
        lines[i] = `${rawKey}: ${found.value}`;
        pending.delete(lowerKey);
      }
    }

    if (pending.size > 0) {
      let insertAt = secEnd;
      while (insertAt > secStart + 1 && lines[insertAt - 1].trim() === '') insertAt--;
      const newLines = [...pending.values()].map(({ key, value }) => `${key}: ${value}`);
      lines.splice(insertAt, 0, ...newLines);
    }
  };

  if (patch.general) {
    applySectionKeyValues('General', patch.general, ['Editor', 'Metadata', 'Difficulty', 'Events', 'TimingPoints', 'HitObjects']);
  }
  if (patch.metadata) {
    applySectionKeyValues('Metadata', patch.metadata, ['Difficulty', 'Events', 'TimingPoints', 'Colours', 'HitObjects']);
  }

  if (patch.colours) {
    const coloursPatch = patch.colours;
    const secStart = lines.findIndex((l) => /^\s*\[Colours\]\s*$/i.test(l));
    if (secStart < 0) {
      let insertAt = lines.findIndex((l) => /^\s*\[HitObjects\]\s*$/i.test(l));
      if (insertAt < 0) insertAt = lines.length;
      const newSection: string[] = ['[Colours]'];
      if (coloursPatch.combo) {
        coloursPatch.combo.slice(0, 8).forEach((rgb, i) => {
          newSection.push(`Combo${i + 1} : ${clampRgbTuple(rgb).join(',')}`);
        });
      }
      if (coloursPatch.sliderTrackOverride) {
        newSection.push(`SliderTrackOverride : ${clampRgbTuple(coloursPatch.sliderTrackOverride).join(',')}`);
      }
      if (coloursPatch.sliderBorder) {
        newSection.push(`SliderBorder : ${clampRgbTuple(coloursPatch.sliderBorder).join(',')}`);
      }
      if (newSection.length > 1) {
        newSection.push('');
        lines.splice(insertAt, 0, ...newSection);
      }
    } else {
      let secEnd = lines.length;
      for (let i = secStart + 1; i < lines.length; i++) {
        if (/^\s*\[[^\]]+\]\s*$/.test(lines[i])) {
          secEnd = i;
          break;
        }
      }
      const preserved: string[] = [];
      for (let i = secStart + 1; i < secEnd; i++) {
        const line = lines[i];
        const trimmed = line.trim();
        if (coloursPatch.combo !== undefined && /^Combo\d+\s*:/i.test(trimmed)) continue;
        if (coloursPatch.sliderTrackOverride !== undefined && /^SliderTrackOverride\s*:/i.test(trimmed)) continue;
        if (coloursPatch.sliderBorder !== undefined && /^SliderBorder\s*:/i.test(trimmed)) continue;
        preserved.push(line);
      }
      while (preserved.length > 0 && preserved[preserved.length - 1].trim() === '') preserved.pop();
      const rebuilt: string[] = [];
      if (coloursPatch.combo !== undefined) {
        coloursPatch.combo.slice(0, 8).forEach((rgb, i) => {
          rebuilt.push(`Combo${i + 1} : ${clampRgbTuple(rgb).join(',')}`);
        });
      }
      if (coloursPatch.sliderTrackOverride) {
        rebuilt.push(`SliderTrackOverride : ${clampRgbTuple(coloursPatch.sliderTrackOverride).join(',')}`);
      }
      if (coloursPatch.sliderBorder) {
        rebuilt.push(`SliderBorder : ${clampRgbTuple(coloursPatch.sliderBorder).join(',')}`);
      }
      const bodyLines = [...rebuilt, ...preserved];
      if (secEnd < lines.length) bodyLines.push('');
      lines.splice(secStart + 1, secEnd - secStart - 1, ...bodyLines);
    }
  }

  if (patch.backgroundFilename !== undefined) {
    const cleanBg = sanitizeOsuSingleLine(patch.backgroundFilename, 260).replace(/"/g, '');
    const secStart = lines.findIndex((l) => /^\s*\[Events\]\s*$/i.test(l));
    if (secStart < 0) {
      if (cleanBg) {
        let insertAt = lines.findIndex((l) => /^\s*\[(TimingPoints|Colours|HitObjects)\]\s*$/i.test(l));
        if (insertAt < 0) insertAt = lines.length;
        lines.splice(insertAt, 0, '[Events]', '//Background and Video events', `0,0,"${cleanBg}",0,0`, '');
      }
    } else {
      let secEnd = lines.length;
      for (let i = secStart + 1; i < lines.length; i++) {
        if (/^\s*\[[^\]]+\]\s*$/.test(lines[i])) {
          secEnd = i;
          break;
        }
      }
      let bgLineIdx = -1;
      let bgCommentIdx = -1;
      for (let i = secStart + 1; i < secEnd; i++) {
        const t = lines[i].trim();
        if (bgCommentIdx < 0 && /^\/\/Background and Video events/i.test(t)) bgCommentIdx = i;
        if (/^(?:0|Background)\s*,/i.test(t)) {
          bgLineIdx = i;
          break;
        }
      }
      if (bgLineIdx >= 0) {
        if (cleanBg) {
          const existingParts = splitEventFields(lines[bgLineIdx]);
          const xOff = existingParts.length > 3 && existingParts[3].trim() !== '' ? existingParts[3].trim() : '0';
          const yOff = existingParts.length > 4 && existingParts[4].trim() !== '' ? existingParts[4].trim() : '0';
          lines[bgLineIdx] = `0,0,"${cleanBg}",${xOff},${yOff}`;
        } else {
          lines.splice(bgLineIdx, 1);
        }
      } else if (cleanBg) {
        const insertAt = bgCommentIdx >= 0 ? bgCommentIdx + 1 : secStart + 1;
        lines.splice(insertAt, 0, `0,0,"${cleanBg}",0,0`);
      }
    }
  }

  return `${hasBom ? '\uFEFF' : ''}${lines.join(eol)}`;
}

/** 拆分 [Events] 逗号行，保留双引号包裹文件名内的逗号。 */
function splitEventFields(line: string): string[] {
  const fields: string[] = [];
  let start = 0;
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') inQuotes = !inQuotes;
    else if (ch === ',' && !inQuotes) {
      fields.push(line.slice(start, i));
      start = i + 1;
    }
  }
  fields.push(line.slice(start));
  return fields;
}

// ---------------------------------------------------------------------------
// 难度解析与仿真工作区
// ---------------------------------------------------------------------------

interface WorkingDiff {
  id: string;
  version: string;
  filename: string;
  mode: number;
  isCurrent: boolean;
  isRaw: boolean;
  beatmap?: EditorBeatmapData;
  rawText?: string;
  initialStored?: StoredDifficulty;
  formatVersion: number;
  sampleMap: Record<string, string>;
  changes: string[];
  dirty: boolean;
}

function matchDifficultyRef(diffs: readonly WorkingDiff[], ref: string): WorkingDiff | undefined {
  const clean = ref.trim().toLowerCase();
  if (!clean) return undefined;
  if (clean === 'current') return diffs.find((d) => d.isCurrent);
  const noExt = clean.endsWith('.osu') ? clean.slice(0, -4) : clean;
  return (
    diffs.find(
      (d) =>
        d.id.trim().toLowerCase() === clean ||
        d.version.trim().toLowerCase() === clean ||
        d.filename.trim().toLowerCase() === clean,
    ) ??
    diffs.find((d) => {
      const fn = d.filename.trim().toLowerCase();
      return (fn.endsWith('.osu') ? fn.slice(0, -4) : fn) === noExt;
    })
  );
}

function resolveTargetDiffs(
  diffs: readonly WorkingDiff[],
  target: MapsetToolsTargetDiffs | undefined,
  currentId: string,
  sourceId: string,
): WorkingDiff[] {
  if (!target || target === 'current') {
    return diffs.filter((d) => d.id === currentId);
  }
  if (target === 'all') {
    return [...diffs];
  }
  if (target === 'other') {
    return diffs.filter((d) => d.id !== sourceId);
  }
  const picked: WorkingDiff[] = [];
  const seen = new Set<string>();
  for (const name of target) {
    const m = matchDifficultyRef(diffs, name);
    if (m && !seen.has(m.id)) {
      seen.add(m.id);
      picked.push(m);
    }
  }
  return picked;
}

function parseRgbString(raw: string | undefined): MapsetToolsRgbTuple | null {
  if (!raw) return null;
  const parts = raw.split(',').map((s) => Number(s.trim()));
  if (parts.length !== 3 || parts.some((n) => !Number.isFinite(n))) return null;
  return clampRgbTuple([parts[0], parts[1], parts[2]]);
}

function extractRawColours(rawText: string): {
  combo: MapsetToolsRgbTuple[];
  sliderTrackOverride: MapsetToolsRgbTuple | null;
  sliderBorder: MapsetToolsRgbTuple | null;
} {
  const comboMap: { idx: number; rgb: MapsetToolsRgbTuple }[] = [];
  let sliderTrackOverride: MapsetToolsRgbTuple | null = null;
  let sliderBorder: MapsetToolsRgbTuple | null = null;
  let inColours = false;
  for (const rawLine of rawText.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('//')) continue;
    if (line.startsWith('[') && line.endsWith(']')) {
      inColours = line.slice(1, -1).toLowerCase() === 'colours';
      continue;
    }
    if (!inColours) continue;
    const cm = /^Combo(\d+)\s*:\s*(.+)$/i.exec(line);
    if (cm) {
      const rgb = parseRgbString(cm[2]);
      if (rgb) comboMap.push({ idx: Number(cm[1]), rgb });
      continue;
    }
    const tm = /^SliderTrackOverride\s*:\s*(.+)$/i.exec(line);
    if (tm) {
      sliderTrackOverride = parseRgbString(tm[1]);
      continue;
    }
    const bm = /^SliderBorder\s*:\s*(.+)$/i.exec(line);
    if (bm) {
      sliderBorder = parseRgbString(bm[1]);
    }
  }
  comboMap.sort((a, b) => a.idx - b.idx);
  return {
    combo: comboMap.slice(0, 8).map((c) => c.rgb),
    sliderTrackOverride,
    sliderBorder,
  };
}

function extractRawSectionMap(rawText: string, targetSection: string): Record<string, string> {
  const out: Record<string, string> = Object.create(null);
  let active = false;
  for (const rawLine of rawText.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('//')) continue;
    if (line.startsWith('[') && line.endsWith(']')) {
      active = line.slice(1, -1).toLowerCase() === targetSection.toLowerCase();
      continue;
    }
    if (!active) continue;
    const idx = line.indexOf(':');
    if (idx <= 0) continue;
    const k = line.slice(0, idx).trim();
    if (!FORBIDDEN_KEYS.has(k.toLowerCase())) out[k] = line.slice(idx + 1).trim();
  }
  return out;
}

function extractRawBackground(rawText: string): string {
  let inEvents = false;
  for (const rawLine of rawText.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('//')) continue;
    if (line.startsWith('[') && line.endsWith(']')) {
      inEvents = line.slice(1, -1).toLowerCase() === 'events';
      continue;
    }
    if (!inEvents) continue;
    const parts = splitEventFields(line);
    const kind = parts[0]?.trim();
    if ((kind === '0' || kind?.toLowerCase() === 'background') && parts[2]) {
      return parts[2].trim().replace(/^"+|"+$/g, '');
    }
  }
  return '';
}

function buildSafeColours(
  combo: readonly MapsetToolsRgbTuple[],
  existingCustom: Readonly<Record<string, string>>,
  sliderTrackOverride?: MapsetToolsRgbTuple | null,
  sliderBorder?: MapsetToolsRgbTuple | null,
): EditorBeatmapData['colours'] {
  const custom = Object.create(null) as Record<string, string>;
  for (const [k, v] of Object.entries(existingCustom)) {
    if (!FORBIDDEN_KEYS.has(k.toLowerCase())) custom[k] = v;
  }
  if (sliderTrackOverride !== undefined) {
    if (sliderTrackOverride === null) delete custom['SliderTrackOverride'];
    else custom['SliderTrackOverride'] = clampRgbTuple(sliderTrackOverride).join(',');
  }
  if (sliderBorder !== undefined) {
    if (sliderBorder === null) delete custom['SliderBorder'];
    else custom['SliderBorder'] = clampRgbTuple(sliderBorder).join(',');
  }
  return {
    combo: combo.slice(0, 8).map(clampRgbTuple),
    custom,
  };
}

function coloursEqual(a: EditorBeatmapData['colours'], b: EditorBeatmapData['colours']): boolean {
  if (a.combo.length !== b.combo.length) return false;
  for (let i = 0; i < a.combo.length; i++) {
    if (a.combo[i][0] !== b.combo[i][0] || a.combo[i][1] !== b.combo[i][1] || a.combo[i][2] !== b.combo[i][2]) {
      return false;
    }
  }
  return (
    (a.custom['SliderTrackOverride'] ?? '') === (b.custom['SliderTrackOverride'] ?? '') &&
    (a.custom['SliderBorder'] ?? '') === (b.custom['SliderBorder'] ?? '')
  );
}

// ---------------------------------------------------------------------------
// 音效复制辅助
// ---------------------------------------------------------------------------

function isDefaultHitSoundFlags(flags: HitSoundFlags): boolean {
  return !flags.whistle && !flags.finish && !flags.clap;
}

function isDefaultHitSample(sample: HitSample): boolean {
  return (
    Boolean(sample.normalSetInherit) &&
    Boolean(sample.additionSetInherit) &&
    sample.customIndex === 0 &&
    sample.volume === 0 &&
    !sample.rawFilename &&
    !sample.sampleRef
  );
}

function isDefaultEdgeSet(pair: SampleBankPair): boolean {
  return (
    Boolean(pair.normalSetInherit) &&
    Boolean(pair.additionSetInherit)
  );
}

function hitSoundFlagsEqual(a: HitSoundFlags, b: HitSoundFlags): boolean {
  return a.whistle === b.whistle && a.finish === b.finish && a.clap === b.clap;
}

function hitSamplesEqual(a: HitSample, b: HitSample): boolean {
  return (
    a.normalSet === b.normalSet &&
    a.additionSet === b.additionSet &&
    Boolean(a.normalSetInherit) === Boolean(b.normalSetInherit) &&
    Boolean(a.additionSetInherit) === Boolean(b.additionSetInherit) &&
    a.customIndex === b.customIndex &&
    a.volume === b.volume &&
    (a.rawFilename ?? '') === (b.rawFilename ?? '') &&
    (a.sampleRef?.entryKey ?? '') === (b.sampleRef?.entryKey ?? '')
  );
}

function edgeSetsEqual(a: SampleBankPair, b: SampleBankPair): boolean {
  return (
    a.normalSet === b.normalSet &&
    a.additionSet === b.additionSet &&
    Boolean(a.normalSetInherit) === Boolean(b.normalSetInherit) &&
    Boolean(a.additionSetInherit) === Boolean(b.additionSetInherit)
  );
}

function cloneHitSample(src: HitSample): HitSample {
  return {
    normalSet: src.normalSet,
    additionSet: src.additionSet,
    ...(src.normalSetInherit ? { normalSetInherit: true } : null),
    ...(src.additionSetInherit ? { additionSetInherit: true } : null),
    customIndex: src.customIndex,
    volume: src.volume,
    ...(src.rawFilename ? { rawFilename: src.rawFilename } : null),
    ...(src.sampleRef ? { sampleRef: { ...src.sampleRef } } : null),
  };
}

function cloneEdgeSet(src: SampleBankPair): SampleBankPair {
  return {
    normalSet: src.normalSet,
    additionSet: src.additionSet,
    ...(src.normalSetInherit ? { normalSetInherit: true } : null),
    ...(src.additionSetInherit ? { additionSetInherit: true } : null),
  };
}

// ---------------------------------------------------------------------------
// 几何优化与排列辅助
// ---------------------------------------------------------------------------

function resolveObjectSelector(
  data: EditorBeatmapData,
  selector: MapsetToolsObjectSelector,
  selectedIds: readonly string[],
): HitObject[] {
  const kindAllowed = (obj: HitObject, kinds?: readonly ('circle' | 'slider' | 'spinner')[]) =>
    !kinds || kinds.length === 0 || kinds.includes(obj.kind);

  if (selector.kind === 'all') {
    return data.hitObjects.filter((o) => kindAllowed(o, selector.objectKinds)).sort((a, b) => a.time - b.time);
  }
  if (selector.kind === 'selected') {
    const set = new Set(selectedIds);
    return data.hitObjects.filter((o) => set.has(o.id)).sort((a, b) => a.time - b.time);
  }
  if (selector.kind === 'ids') {
    const set = new Set(selector.ids);
    return data.hitObjects.filter((o) => set.has(o.id)).sort((a, b) => a.time - b.time);
  }
  if (selector.kind === 'time_range') {
    const lo = Math.min(selector.startMs, selector.endMs) - 2;
    const hi = Math.max(selector.startMs, selector.endMs) + 2;
    return data.hitObjects
      .filter((o) => o.time >= lo && o.time <= hi && kindAllowed(o, selector.objectKinds))
      .sort((a, b) => a.time - b.time);
  }
  // nearest
  let best: HitObject | null = null;
  let bestDist = 15_000;
  for (const o of data.hitObjects) {
    if (!kindAllowed(o, selector.objectKinds)) continue;
    const d = Math.abs(o.time - selector.timeMs);
    if (d < bestDist) {
      bestDist = d;
      best = o;
    }
  }
  return best ? [best] : [];
}

interface SimulationState {
  diffs: WorkingDiff[];
  currentCommands: EditorCommand[];
  affectedObjectIds: Set<string>;
  warnings: string[];
  requiresObjectEditing: boolean;
  focusTimeMs: number | null;
  sharedMetadataChanged: boolean;
  backgroundChanged: boolean;
  currentTimingPointsChanged: boolean;
}

async function loadWorkingDiffs(params: {
  beatmapData: EditorBeatmapData;
  difficultySet: DifficultySet | null;
  projectId: string | null;
  assetStore: ProjectAssetStore;
  formatVersion: number;
  sampleMap: Record<string, string>;
}): Promise<WorkingDiff[]> {
  const { beatmapData, difficultySet, projectId, assetStore, formatVersion, sampleMap } = params;
  const currentId = difficultySet?.currentId ?? 'current';
  const currentEntry = difficultySet?.entries.find((e) => e.id === currentId);
  const diffs: WorkingDiff[] = [
    {
      id: currentId,
      version: beatmapData.metadata.version || currentEntry?.version || 'Current',
      filename: currentEntry?.filename || osuExportFilename(beatmapData.metadata),
      mode: 0,
      isCurrent: true,
      isRaw: false,
      beatmap: structuredClone(beatmapData),
      formatVersion,
      sampleMap: { ...sampleMap },
      changes: [],
      dirty: false,
    },
  ];

  if (difficultySet && projectId) {
    for (const entry of difficultySet.entries) {
      if (entry.id === currentId) continue;
      const stored = await assetStore.loadDifficulty(projectId, entry.id).catch(() => null);
      if (!stored) continue;
      if (stored.kind === 'beatmap') {
        diffs.push({
          id: entry.id,
          version: stored.beatmap.metadata.version || entry.version,
          filename: entry.filename,
          mode: entry.mode,
          isCurrent: false,
          isRaw: false,
          beatmap: structuredClone(stored.beatmap),
          initialStored: structuredClone(stored),
          formatVersion: stored.formatVersion,
          sampleMap: { ...stored.sampleMap },
          changes: [],
          dirty: false,
        });
      } else {
        diffs.push({
          id: entry.id,
          version: entry.version,
          filename: entry.filename,
          mode: entry.mode,
          isCurrent: false,
          isRaw: true,
          rawText: stored.text,
          initialStored: structuredClone(stored),
          formatVersion: 14,
          sampleMap: {},
          changes: [],
          dirty: false,
        });
      }
    }
  }
  return diffs;
}

function simulateOperations(
  diffs: WorkingDiff[],
  operations: readonly MapsetToolsOperation[],
  opts: {
    liveBeatmap?: EditorBeatmap;
    selectedIds: readonly string[];
    beatDivisor?: number;
  },
): SimulationState {
  const currentDiff = diffs.find((d) => d.isCurrent)!;
  const currentId = currentDiff.id;
  const sim: SimulationState = {
    diffs,
    currentCommands: [],
    affectedObjectIds: new Set(),
    warnings: [],
    requiresObjectEditing: false,
    focusTimeMs: null,
    sharedMetadataChanged: false,
    backgroundChanged: false,
    currentTimingPointsChanged: false,
  };

  const noteFocus = (t: number) => {
    if (sim.focusTimeMs === null && Number.isFinite(t)) sim.focusTimeMs = Math.max(0, Math.round(t));
  };

  const resolveBankChoice = (
    choice: 'auto' | 'normal' | 'soft' | 'drum',
    fallbackSet: 'normal' | 'soft' | 'drum',
  ): { set: 'normal' | 'soft' | 'drum'; inherit?: true } => {
    if (choice === 'auto') return { set: fallbackSet, inherit: true };
    return { set: choice };
  };

  const applyHitSoundPatch = (
    cur: HitSoundFlags,
    patch?: { whistle?: boolean; finish?: boolean; clap?: boolean },
  ): HitSoundFlags => ({
    whistle: patch?.whistle !== undefined ? Boolean(patch.whistle) : cur.whistle,
    finish: patch?.finish !== undefined ? Boolean(patch.finish) : cur.finish,
    clap: patch?.clap !== undefined ? Boolean(patch.clap) : cur.clap,
  });

  const applyHitSamplePatch = (
    cur: HitSample,
    patch: {
      normalSet?: 'auto' | 'normal' | 'soft' | 'drum';
      additionSet?: 'auto' | 'normal' | 'soft' | 'drum';
      volume?: number;
      customIndex?: number;
    },
  ): HitSample => {
    const next = cloneHitSample(cur);
    if (patch.normalSet !== undefined) {
      const r = resolveBankChoice(patch.normalSet, cur.normalSet);
      next.normalSet = r.set;
      if (r.inherit) next.normalSetInherit = true;
      else delete next.normalSetInherit;
    }
    if (patch.additionSet !== undefined) {
      const r = resolveBankChoice(patch.additionSet, cur.additionSet);
      next.additionSet = r.set;
      if (r.inherit) next.additionSetInherit = true;
      else delete next.additionSetInherit;
    }
    if (patch.volume !== undefined && Number.isFinite(patch.volume)) {
      next.volume = Math.round(clamp(patch.volume, 0, 100));
    }
    if (patch.customIndex !== undefined && Number.isFinite(patch.customIndex)) {
      next.customIndex = Math.round(clamp(patch.customIndex, 0, 100));
    }
    return next;
  };

  const applyEdgeSetPatch = (
    cur: SampleBankPair,
    patch: { normalSet?: 'auto' | 'normal' | 'soft' | 'drum'; additionSet?: 'auto' | 'normal' | 'soft' | 'drum' },
  ): SampleBankPair => {
    const next = cloneEdgeSet(cur);
    if (patch.normalSet !== undefined) {
      const r = resolveBankChoice(patch.normalSet, cur.normalSet);
      next.normalSet = r.set;
      if (r.inherit) next.normalSetInherit = true;
      else delete next.normalSetInherit;
    }
    if (patch.additionSet !== undefined) {
      const r = resolveBankChoice(patch.additionSet, cur.additionSet);
      next.additionSet = r.set;
      if (r.inherit) next.additionSetInherit = true;
      else delete next.additionSetInherit;
    }
    return next;
  };

  const workingToLiveTimingRow = new WeakMap<TimingPointRow, TimingPointRow>();
  for (const row of currentDiff.beatmap?.timingPoints ?? []) {
    const live = row.id ? opts.liveBeatmap?.getTimingPointById(row.id) : undefined;
    workingToLiveTimingRow.set(row, live ?? row);
  }
  // Commands execute after simulation. Each next command must expect the previous post-edit row.
  const updateTimingRow = (existing: TimingPointRow, updated: TimingPointRow) => {
    const liveTarget = workingToLiveTimingRow.get(existing) ?? existing;
    updated.id = liveTarget.id ?? existing.id;
    sim.currentCommands.push(new UpdateTimingPointCommand(liveTarget, updated));
    workingToLiveTimingRow.delete(existing);
    workingToLiveTimingRow.set(updated, updated);
  };
  const addTimingRow = (inserted: TimingPointRow) => {
    ensureTimingPointId(inserted);
    sim.currentCommands.push(new AddTimingPointCommand(inserted));
    workingToLiveTimingRow.set(inserted, inserted);
  };

  for (const op of operations) {
    if (op.op === 'sync_colours') {
      const src = op.sourceDifficulty ? matchDifficultyRef(diffs, op.sourceDifficulty) : currentDiff;
      if (!src) {
        sim.warnings.push(`找不到源难度「${op.sourceDifficulty}」`);
        continue;
      }
      const srcColours = src.isRaw
        ? extractRawColours(src.rawText ?? '')
        : {
            combo: src.beatmap!.colours.combo,
            sliderTrackOverride: parseRgbString(src.beatmap!.colours.custom['SliderTrackOverride']),
            sliderBorder: parseRgbString(src.beatmap!.colours.custom['SliderBorder']),
          };
      const combo = op.comboColours ?? srcColours.combo;
      const includeSlider = op.includeSliderColours !== false;
      const trackOverride =
        op.sliderTrackOverride !== undefined
          ? op.sliderTrackOverride
          : includeSlider
            ? srcColours.sliderTrackOverride
            : undefined;
      const borderOverride =
        op.sliderBorder !== undefined
          ? op.sliderBorder
          : includeSlider
            ? srcColours.sliderBorder
            : undefined;

      if (combo.length === 0 && trackOverride === undefined && borderOverride === undefined) {
        sim.warnings.push('源难度没有可同步的 Combo 颜色');
        continue;
      }

      const targets = resolveTargetDiffs(diffs, op.targetDifficulties, currentId, src.id);
      for (const dst of targets) {
        if (dst.isRaw) {
          const nextRaw = patchRawOsuText(dst.rawText ?? '', {
            colours: {
              combo: combo.length > 0 ? combo : undefined,
              ...(trackOverride !== undefined ? { sliderTrackOverride: trackOverride } : {}),
              ...(borderOverride !== undefined ? { sliderBorder: borderOverride } : {}),
            },
          });
          if (nextRaw !== dst.rawText) {
            dst.rawText = nextRaw;
            dst.dirty = true;
            dst.changes.push(`同步 Combo 颜色（${combo.length} 组）`);
          }
        } else if (dst.beatmap) {
          const nextColours = buildSafeColours(
            combo.length > 0 ? combo : dst.beatmap.colours.combo,
            dst.beatmap.colours.custom,
            trackOverride,
            borderOverride,
          );
          if (!coloursEqual(dst.beatmap.colours, nextColours)) {
            if (dst.isCurrent) {
              sim.currentCommands.push(new SetColoursCommand(dst.beatmap.colours, nextColours, '对齐 Combo 颜色'));
            }
            dst.beatmap.colours = nextColours;
            dst.dirty = true;
            dst.changes.push(`同步 Combo 颜色（${nextColours.combo.length} 组）`);
          }
        }
      }
      continue;
    }

    if (op.op === 'sync_metadata') {
      const src = op.sourceDifficulty ? matchDifficultyRef(diffs, op.sourceDifficulty) : currentDiff;
      if (!src) {
        sim.warnings.push(`找不到源难度「${op.sourceDifficulty}」`);
        continue;
      }
      const srcMetaRaw = src.isRaw ? extractRawSectionMap(src.rawText ?? '', 'Metadata') : null;
      const resolvedValues: Partial<Record<MapsetToolsMetadataSyncField, string>> = {};
      for (const field of op.fields) {
        if (op.overrides && op.overrides[field] !== undefined) {
          resolvedValues[field] = sanitizeOsuSingleLine(String(op.overrides[field]), field === 'tags' ? 1000 : 200);
        } else if (src.beatmap) {
          resolvedValues[field] = sanitizeOsuSingleLine(src.beatmap.metadata[field], field === 'tags' ? 1000 : 200);
        } else if (srcMetaRaw) {
          resolvedValues[field] = sanitizeOsuSingleLine(srcMetaRaw[METADATA_FIELD_TO_OSU_KEY[field]] ?? '', field === 'tags' ? 1000 : 200);
        }
      }
      const targets = resolveTargetDiffs(diffs, op.targetDifficulties, currentId, src.id);
      for (const dst of targets) {
        const changedFields: string[] = [];
        if (dst.isRaw) {
          const rawPatch: Record<string, string> = Object.create(null);
          for (const field of op.fields) {
            const val = resolvedValues[field];
            if (val === undefined) continue;
            rawPatch[METADATA_FIELD_TO_OSU_KEY[field]] = val;
            changedFields.push(field);
          }
          const nextRaw = patchRawOsuText(dst.rawText ?? '', { metadata: rawPatch });
          if (nextRaw !== dst.rawText) {
            dst.rawText = nextRaw;
            dst.dirty = true;
            dst.changes.push(`同步元数据（${changedFields.join(' / ')}）`);
          }
        } else if (dst.beatmap) {
          for (const field of op.fields) {
            const val = resolvedValues[field];
            if (val === undefined || dst.beatmap.metadata[field] === val) continue;
            if (dst.isCurrent) {
              sim.currentCommands.push(new SetMetadataFieldCommand(field, dst.beatmap.metadata[field], val));
            }
            dst.beatmap.metadata[field] = val;
            changedFields.push(field);
            if (field === 'title' || field === 'artist' || field === 'creator') {
              sim.sharedMetadataChanged = true;
            }
          }
          if (changedFields.length > 0) {
            dst.dirty = true;
            dst.changes.push(`同步元数据（${changedFields.join(' / ')}）`);
          }
        }
      }
      continue;
    }

    if (op.op === 'sync_general') {
      const src = op.sourceDifficulty ? matchDifficultyRef(diffs, op.sourceDifficulty) : currentDiff;
      if (!src) {
        sim.warnings.push(`找不到源难度「${op.sourceDifficulty}」`);
        continue;
      }
      const srcGenRaw = src.isRaw ? extractRawSectionMap(src.rawText ?? '', 'General') : null;
      const patchValues: Partial<GeneralSettings> = {};
      for (const field of op.fields) {
        const rawOverride = op.overrides?.[field];
        const rawFromSrc = src.beatmap
          ? src.beatmap.general[field]
          : srcGenRaw?.[GENERAL_FIELD_TO_OSU_KEY[field]];
        const chosen = rawOverride !== undefined ? rawOverride : rawFromSrc;
        if (chosen === undefined) continue;
        if (field === 'audioLeadIn') patchValues.audioLeadIn = clampAudioLeadIn(Number(chosen));
        else if (field === 'previewTime') patchValues.previewTime = clampPreviewTime(Number(chosen));
        else if (field === 'stackLeniency') patchValues.stackLeniency = clampStackLeniency(Number(chosen));
        else if (field === 'sampleVolume') patchValues.sampleVolume = clampSampleVolume(Number(chosen));
        else if (field === 'countdown') patchValues.countdown = clampCountdown(Number(chosen));
        else if (field === 'sampleSet') {
          const s = String(chosen).toLowerCase();
          patchValues.sampleSet = s === 'soft' || s === '2' ? 'soft' : s === 'drum' || s === '3' ? 'drum' : 'normal';
        } else if (
          field === 'letterboxInBreaks' ||
          field === 'widescreenStoryboard' ||
          field === 'epilepsyWarning' ||
          field === 'samplesMatchPlaybackRate'
        ) {
          patchValues[field] = chosen === true || chosen === '1' || chosen === 1;
        }
      }
      const targets = resolveTargetDiffs(diffs, op.targetDifficulties, currentId, src.id);
      for (const dst of targets) {
        if (dst.isRaw) {
          const rawPatch: Record<string, string> = Object.create(null);
          for (const field of op.fields) {
            if (patchValues[field] !== undefined) {
              rawPatch[GENERAL_FIELD_TO_OSU_KEY[field]] = formatGeneralKeyForRaw(field, patchValues[field]);
            }
          }
          const nextRaw = patchRawOsuText(dst.rawText ?? '', { general: rawPatch });
          if (nextRaw !== dst.rawText) {
            dst.rawText = nextRaw;
            dst.dirty = true;
            dst.changes.push(`同步常规设置（${op.fields.join(' / ')}）`);
          }
        } else if (dst.beatmap) {
          const before = structuredClone(dst.beatmap.general);
          const after: GeneralSettings = { ...before, ...patchValues };
          if (JSON.stringify(before) !== JSON.stringify(after)) {
            if (dst.isCurrent) {
              sim.currentCommands.push(new SetGeneralSettingsCommand(before, after, '同步常规设置'));
            }
            dst.beatmap.general = after;
            dst.dirty = true;
            dst.changes.push(`同步常规设置（${op.fields.join(' / ')}）`);
          }
        }
      }
      continue;
    }

    if (op.op === 'sync_background') {
      const src = op.sourceDifficulty ? matchDifficultyRef(diffs, op.sourceDifficulty) : currentDiff;
      if (!src) {
        sim.warnings.push(`找不到源难度「${op.sourceDifficulty}」`);
        continue;
      }
      const rawBg =
        op.backgroundFilename !== undefined
          ? op.backgroundFilename
          : src.isRaw
            ? extractRawBackground(src.rawText ?? '')
            : (src.beatmap?.events.background ?? '');
      const cleanBg = sanitizeOsuSingleLine(rawBg, 260).replace(/"/g, '');
      const nextBg = cleanBg || undefined;

      const targets = resolveTargetDiffs(diffs, op.targetDifficulties, currentId, src.id);
      for (const dst of targets) {
        if (dst.isRaw) {
          const nextRaw = patchRawOsuText(dst.rawText ?? '', { backgroundFilename: cleanBg });
          if (nextRaw !== dst.rawText) {
            dst.rawText = nextRaw;
            dst.dirty = true;
            dst.changes.push(cleanBg ? `同步背景为 ${cleanBg}` : '清空背景');
          }
        } else if (dst.beatmap) {
          if ((dst.beatmap.events.background ?? undefined) !== nextBg) {
            if (dst.isCurrent) {
              sim.currentCommands.push(new SetBackgroundCommand(dst.beatmap.events.background, nextBg));
              sim.backgroundChanged = true;
            }
            dst.beatmap.events.background = nextBg;
            dst.dirty = true;
            dst.changes.push(nextBg ? `同步背景为 ${nextBg}` : '清空背景');
          }
        }
      }
      continue;
    }

    if (op.op === 'copy_hitsounds') {
      const src = op.sourceDifficulty ? matchDifficultyRef(diffs, op.sourceDifficulty) : currentDiff;
      if (!src || src.isRaw || !src.beatmap) {
        sim.warnings.push(`源难度「${op.sourceDifficulty || currentDiff.version}」不是可读取的 osu!standard 难度`);
        continue;
      }
      const tol = clamp(op.timeToleranceMs ?? 2, 1, 10);
      const srcBeatmap = src.beatmap;
      const srcGreenLines = srcBeatmap.timingPoints.filter((tp) => !tp.uninherited);
      const targets = resolveTargetDiffs(diffs, op.targetDifficulties, currentId, src.id);

      for (const dst of targets) {
        if (dst.id === src.id) continue;
        if (dst.isRaw || !dst.beatmap) {
          sim.warnings.push(`已跳过非标准模式难度「${dst.version}」（不支持直接复制物件音效）`);
          continue;
        }
        const dstBeatmap = dst.beatmap;
        let tpChanged = 0;
        let objChanged = 0;

        if (op.includeTimingPoints && srcGreenLines.length > 0) {
          const cp = new ControlPoints(dstBeatmap.timingPoints);
          const usedDstGreenIndices = new Set<number>();

          for (const sg of srcGreenLines) {
            let matchedIdx = -1;
            let bestDt = tol + 1e-6;
            for (let i = 0; i < dstBeatmap.timingPoints.length; i++) {
              if (usedDstGreenIndices.has(i)) continue;
              const row = dstBeatmap.timingPoints[i];
              if (row.uninherited) continue;
              const dt = Math.abs(row.time - sg.time);
              if (dt <= bestDt) {
                bestDt = dt;
                matchedIdx = i;
              }
            }
            if (matchedIdx >= 0) {
              usedDstGreenIndices.add(matchedIdx);
              const existing = dstBeatmap.timingPoints[matchedIdx];
              const isEmptySample = existing.sampleSet === 'normal' && existing.sampleIndex === 0 && existing.volume === 100;
              if (
                (op.overwriteExisting || isEmptySample) &&
                (existing.sampleSet !== sg.sampleSet || existing.sampleIndex !== sg.sampleIndex || existing.volume !== sg.volume)
              ) {
                const updated: TimingPointRow = {
                  ...existing,
                  sampleSet: sg.sampleSet,
                  sampleIndex: sg.sampleIndex,
                  volume: sg.volume,
                  raw: undefined,
                };
                if (dst.isCurrent) updateTimingRow(existing, updated);
                dstBeatmap.timingPoints[matchedIdx] = updated;
                tpChanged++;
              }
            } else {
              const sv = cp.svAt(sg.time);
              const kiai = cp.kiaiAt(sg.time);
              const tpInfo = cp.timingPointAt(sg.time);
              const inserted: TimingPointRow = {
                time: sg.time,
                beatLength: -100 / Math.max(0.1, sv),
                meter: tpInfo.meter,
                sampleSet: sg.sampleSet,
                sampleIndex: sg.sampleIndex,
                volume: sg.volume,
                uninherited: false,
                effects: kiai ? 1 : 0,
              };
              if (dst.isCurrent) addTimingRow(inserted);
              usedDstGreenIndices.add(dstBeatmap.timingPoints.length);
              dstBeatmap.timingPoints.push(inserted);
              tpChanged++;
            }
          }
          if (tpChanged > 0) {
            dstBeatmap.timingPoints.sort(compareTimingPoints);
            if (dst.isCurrent) sim.currentTimingPointsChanged = true;
          }
        }

        if (op.includeObjects && srcBeatmap.hitObjects.length > 0) {
          const usedSrcIdx = new Set<number>();
          for (const dstObj of dstBeatmap.hitObjects) {
            let bestSrcIdx = -1;
            let bestDt = tol + 1e-6;
            for (let i = 0; i < srcBeatmap.hitObjects.length; i++) {
              if (usedSrcIdx.has(i)) continue;
              const srcObj = srcBeatmap.hitObjects[i];
              const dt = Math.abs(srcObj.time - dstObj.time);
              if (dt < bestDt || (Math.abs(dt - bestDt) < 1e-6 && srcObj.kind === dstObj.kind)) {
                bestDt = dt;
                bestSrcIdx = i;
              }
            }
            if (bestSrcIdx < 0) continue;
            usedSrcIdx.add(bestSrcIdx);
            const srcObj = srcBeatmap.hitObjects[bestSrcIdx];
            let thisObjChanged = false;

            if ((op.overwriteExisting || isDefaultHitSoundFlags(dstObj.hitSound)) && !hitSoundFlagsEqual(dstObj.hitSound, srcObj.hitSound)) {
              const nextFlags = { ...srcObj.hitSound };
              if (dst.isCurrent) sim.currentCommands.push(new SetHitSoundCommand(dstObj.id, dstObj.hitSound, nextFlags));
              dstObj.hitSound = nextFlags;
              thisObjChanged = true;
            }
            if ((op.overwriteExisting || isDefaultHitSample(dstObj.hitSample)) && !hitSamplesEqual(dstObj.hitSample, srcObj.hitSample)) {
              const nextSample = cloneHitSample(srcObj.hitSample);
              if (dst.isCurrent) sim.currentCommands.push(new SetHitSampleCommand(dstObj.id, dstObj.hitSample, nextSample));
              dstObj.hitSample = nextSample;
              thisObjChanged = true;
            }
            if (dstObj.kind === 'slider' && srcObj.kind === 'slider') {
              const nodeCount = Math.min(dstObj.edgeSounds.length, srcObj.edgeSounds.length);
              for (let n = 0; n < nodeCount; n++) {
                const sf = srcObj.edgeSounds[n];
                const df = dstObj.edgeSounds[n];
                if (sf && df && (op.overwriteExisting || isDefaultHitSoundFlags(df)) && !hitSoundFlagsEqual(df, sf)) {
                  const nextF = { ...sf };
                  if (dst.isCurrent) sim.currentCommands.push(new SetSliderEdgeSoundCommand(dstObj.id, n, df, nextF));
                  dstObj.edgeSounds[n] = nextF;
                  thisObjChanged = true;
                }
                const ss = srcObj.edgeSets[n];
                const ds = dstObj.edgeSets[n];
                if (ss && ds && (op.overwriteExisting || isDefaultEdgeSet(ds)) && !edgeSetsEqual(ds, ss)) {
                  const nextS = cloneEdgeSet(ss);
                  if (dst.isCurrent) sim.currentCommands.push(new SetSliderEdgeSetsCommand(dstObj.id, n, ds, nextS));
                  dstObj.edgeSets[n] = nextS;
                  thisObjChanged = true;
                }
              }
            }
            if (thisObjChanged) {
              objChanged++;
              if (dst.isCurrent) {
                sim.affectedObjectIds.add(dstObj.id);
                noteFocus(dstObj.time);
              }
            }
          }
        }

        if (tpChanged > 0 || objChanged > 0) {
          dst.dirty = true;
          const parts: string[] = [];
          if (tpChanged > 0) parts.push(`${tpChanged} 条绿线音效`);
          if (objChanged > 0) parts.push(`${objChanged} 个物件音效`);
          dst.changes.push(`从「${src.version}」复制 ${parts.join('、')}`);
        }
      }
      continue;
    }

    if (op.op === 'fix_issues') {
      const data = currentDiff.beatmap!;
      if (op.issueKinds.includes('overlapping_green_lines')) {
        const greens = data.timingPoints
          .map((row, idx) => ({ row, idx }))
          .filter((item) => !item.row.uninherited && Number.isFinite(item.row.time))
          .sort((a, b) => a.row.time - b.row.time || a.idx - b.idx);
        const toRemoveIndices = new Set<number>();
        for (let i = 0; i < greens.length; ) {
          const t0 = greens[i].row.time;
          let j = i + 1;
          while (j < greens.length && Math.abs(greens[j].row.time - t0) <= 0.5) j++;
          if (j - i >= 2) {
            for (let k = i; k < j - 1; k++) {
              toRemoveIndices.add(greens[k].idx);
              const liveRow = workingToLiveTimingRow.get(greens[k].row);
              if (liveRow) {
                sim.currentCommands.push(new RemoveTimingPointCommand(liveRow));
                workingToLiveTimingRow.delete(greens[k].row);
              }
              noteFocus(greens[k].row.time);
            }
          }
          i = j;
        }
        if (toRemoveIndices.size > 0) {
          data.timingPoints = data.timingPoints.filter((_, idx) => !toRemoveIndices.has(idx));
          currentDiff.dirty = true;
          sim.currentTimingPointsChanged = true;
          currentDiff.changes.push(`清理 ${toRemoveIndices.size} 条重叠绿线`);
        }
      }

      if ((op.issueKinds as readonly string[]).includes('offscreen_objects')) {
        sim.warnings.push('十云不支持自动移动出界物件，请在编辑器手动调整位置');
      }
      continue;
    }

    if (op.op === 'snap_objects') {
      const targets = resolveTargetDiffs(diffs, op.targetDifficulties ?? 'current', currentId, currentId);
      for (const dst of targets) {
        if (dst.isRaw || !dst.beatmap) {
          sim.warnings.push(`非标准模式难度「${dst.version}」暂不支持自动对齐时间轴，已跳过`);
          continue;
        }
        const data = dst.beatmap;
        let targetIds: ReadonlySet<string> | undefined;
        if (op.target) {
          const picked = resolveObjectSelector(data, op.target, dst.isCurrent ? opts.selectedIds : []);
          targetIds = new Set(picked.map((o) => o.id));
          if (targetIds.size === 0) continue;
        }
        const plan = planSnapAlignment(data, {
          currentDivisor: opts.beatDivisor ?? data.editor.beatDivisor ?? 4,
          divisors: op.divisors,
          toleranceMs: op.toleranceMs,
          includeSliderTails: op.includeSliderTails,
          includeSpinnerEnds: op.includeSpinnerEnds,
          targetIds,
        });
        if (!plan.hasRedLine) {
          sim.warnings.push(`难度「${dst.version}」缺少红线，无法对齐时间轴`);
          continue;
        }
        if (plan.timeChanges.length === 0 && plan.sliderLengthChanges.length === 0) {
          continue;
        }
        sim.requiresObjectEditing = true;
        if (dst.isCurrent) {
          const workingObjects = new Map(data.hitObjects.map(obj => [obj.id, obj]));
          if (plan.timeChanges.length > 0 && opts.liveBeatmap) {
            sim.currentCommands.push(new MoveObjectTimesCommand(
              { getObject: id => workingObjects.get(id) }, plan.timeChanges,
            ));
          }
          for (const sl of plan.sliderLengthChanges) {
            const targetSlider = workingObjects.get(sl.id);
            if (targetSlider?.kind === 'slider') {
              sim.currentCommands.push(
                new SetSliderGeometryCommand(
                  targetSlider,
                  { curvePoints: targetSlider.curvePoints, pixelLength: sl.afterPixelLength },
                  '对齐滑条尾到时间轴',
                ),
              );
            }
          }
          for (const id of plan.affectedObjectIds) sim.affectedObjectIds.add(id);
          if (plan.firstTimeMs !== null) noteFocus(plan.firstTimeMs);
        }
        const timeMap = new Map(plan.timeChanges.map((c) => [c.id, c]));
        const lenMap = new Map(plan.sliderLengthChanges.map((s) => [s.id, s.afterPixelLength]));
        data.hitObjects = data.hitObjects
          .map((obj) => {
            const tc = timeMap.get(obj.id);
            const nl = lenMap.get(obj.id);
            if (!tc && nl === undefined) return obj;
            const nextObj = structuredClone(obj);
            if (tc) {
              nextObj.time = tc.time;
              if (nextObj.kind === 'spinner' && tc.endTime !== undefined) {
                nextObj.endTime = tc.endTime;
              }
            }
            if (nextObj.kind === 'slider' && nl !== undefined) {
              nextObj.pixelLength = nl;
            }
            return nextObj;
          })
          .sort((a, b) => a.time - b.time);
        dst.dirty = true;
        dst.changes.push(`对齐 ${plan.affectedObjectIds.length} 个物件（${plan.fixedPartCount} 处脱拍）到时间轴`);
      }
      continue;
    }

    if (op.op === 'edit_objects') {
      const data = currentDiff.beatmap!;
      const targets = resolveObjectSelector(data, op.target, opts.selectedIds);
      if (targets.length === 0) {
        sim.warnings.push('未找到要修改的物件');
        continue;
      }
      const changedIds = new Set<string>();
      const detailParts: string[] = [];

      const rawOp = op as unknown as Record<string, unknown>;
      if (rawOp.timeMs !== undefined || rawOp.time !== undefined || rawOp.timeDeltaMs !== undefined || rawOp.endTimeMs !== undefined || rawOp.endTime !== undefined || rawOp.endTimeDeltaMs !== undefined || rawOp.x !== undefined || rawOp.y !== undefined || rawOp.newCombo !== undefined) {
        sim.warnings.push('十云不支持直接修改物件时间、坐标或 NewCombo，已忽略该修改');
        continue;
      }
      // 4. Hitsound 修改（不要求物件编辑模式）
      if (
        op.hitSound !== undefined ||
        op.normalSet !== undefined ||
        op.additionSet !== undefined ||
        op.volume !== undefined ||
        op.customIndex !== undefined
      ) {
        let hsCount = 0;
        for (const t of targets) {
          const obj = data.hitObjects.find((o) => o.id === t.id);
          if (!obj) continue;
          if (op.sliderNodeIndex !== undefined && obj.kind !== 'slider') continue;
          let objHsChanged = false;
          if (obj.kind === 'slider') {
            const nodeIndices =
              op.sliderNodeIndex !== undefined
                ? [clamp(Math.round(op.sliderNodeIndex), 0, obj.spanCount)]
                : Array.from({ length: obj.spanCount + 1 }, (_, idx) => idx);
            for (const n of nodeIndices) {
              if (op.hitSound) {
                const curF = obj.edgeSounds[n] ?? defaultHitSound();
                const nextF = applyHitSoundPatch(curF, op.hitSound);
                if (!hitSoundFlagsEqual(curF, nextF)) {
                  sim.currentCommands.push(new SetSliderEdgeSoundCommand(obj.id, n, curF, nextF));
                  obj.edgeSounds[n] = nextF;
                  objHsChanged = true;
                }
              }
              if (op.normalSet !== undefined || op.additionSet !== undefined) {
                const curS = obj.edgeSets[n] ?? {
                  normalSet: obj.hitSample.normalSet,
                  additionSet: obj.hitSample.additionSet,
                  ...(obj.hitSample.normalSetInherit ? { normalSetInherit: true } : null),
                  ...(obj.hitSample.additionSetInherit ? { additionSetInherit: true } : null),
                };
                const nextS = applyEdgeSetPatch(curS, { normalSet: op.normalSet, additionSet: op.additionSet });
                if (!edgeSetsEqual(curS, nextS)) {
                  sim.currentCommands.push(new SetSliderEdgeSetsCommand(obj.id, n, curS, nextS));
                  obj.edgeSets[n] = nextS;
                  objHsChanged = true;
                }
              }
            }
          } else {
            if (op.hitSound) {
              const nextF = applyHitSoundPatch(obj.hitSound, op.hitSound);
              if (!hitSoundFlagsEqual(obj.hitSound, nextF)) {
                sim.currentCommands.push(new SetHitSoundCommand(obj.id, obj.hitSound, nextF));
                obj.hitSound = nextF;
                objHsChanged = true;
              }
            }
          }

          if (
            op.sliderNodeIndex === undefined &&
            (op.normalSet !== undefined ||
              op.additionSet !== undefined ||
              op.volume !== undefined ||
              op.customIndex !== undefined)
          ) {
            const nextSample = applyHitSamplePatch(obj.hitSample, {
              normalSet: op.normalSet,
              additionSet: op.additionSet,
              volume: op.volume,
              customIndex: op.customIndex,
            });
            if (!hitSamplesEqual(obj.hitSample, nextSample)) {
              sim.currentCommands.push(new SetHitSampleCommand(obj.id, obj.hitSample, nextSample));
              obj.hitSample = nextSample;
              objHsChanged = true;
            }
          }

          if (objHsChanged) {
            changedIds.add(obj.id);
            hsCount++;
          }
        }
        if (hsCount > 0) detailParts.push('音效');
      }

      if (changedIds.size > 0) {
        for (const id of changedIds) sim.affectedObjectIds.add(id);
        const firstObj = data.hitObjects.find((o) => changedIds.has(o.id));
        if (firstObj) noteFocus(firstObj.time);
        currentDiff.dirty = true;
        currentDiff.changes.push(`修改 ${changedIds.size} 个物件（${detailParts.join(' / ')}）`);
      } else {
        sim.warnings.push('所选物件属性与目标值一致，无需修改');
      }
      continue;
    }

    if (op.op === 'edit_timing_points') {
      const data = currentDiff.beatmap!;
      const tol = clamp(op.timeToleranceMs ?? 2, 1, 10);
      const timeMs = Math.round(op.timeMs);

      if (op.action === 'delete') {
        const lineKind = op.lineKind ?? 'all';
        const matches = data.timingPoints.filter((tp) => {
          if (Math.abs(tp.time - timeMs) > tol) return false;
          if (lineKind === 'green') return !tp.uninherited;
          if (lineKind === 'red') return tp.uninherited;
          return true;
        });
        if (matches.length === 0) {
          sim.warnings.push(`在 ${timeMs}ms 附近未找到可删除的${lineKind === 'green' ? '绿线' : lineKind === 'red' ? '红线' : '红/绿线'}`);
          continue;
        }
        const totalRed = data.timingPoints.filter((tp) => tp.uninherited).length;
        let removedRed = 0;
        const toRemove = new Set<TimingPointRow>();
        for (const row of matches) {
          if (row.uninherited && totalRed - removedRed <= 1) {
            sim.warnings.push('至少需保留一条基准红线');
            continue;
          }
          if (row.uninherited) removedRed++;
          toRemove.add(row);
          const liveRow = workingToLiveTimingRow.get(row) ?? row;
          sim.currentCommands.push(new RemoveTimingPointCommand(liveRow));
          workingToLiveTimingRow.delete(row);
        }
        if (toRemove.size > 0) {
          data.timingPoints = data.timingPoints.filter((tp) => !toRemove.has(tp));
          noteFocus(timeMs);
          currentDiff.dirty = true;
          sim.currentTimingPointsChanged = true;
          currentDiff.changes.push(`删除 ${toRemove.size} 条时间轴线`);
        }
        continue;
      }

      const wantUninherited = op.action === 'upsert_red';
      const existingIdx = data.timingPoints.findIndex(
        (tp) => tp.uninherited === wantUninherited && Math.abs(tp.time - timeMs) <= tol,
      );
      if (existingIdx >= 0) {
        const existing = data.timingPoints[existingIdx];
        const nextEffects =
          op.kiai !== undefined ? (op.kiai ? existing.effects | 1 : existing.effects & ~1) : existing.effects;
        const nextBeatLength = wantUninherited
          ? op.bpm !== undefined && Number.isFinite(op.bpm)
            ? 60_000 / clamp(op.bpm, 20, 1000)
            : existing.beatLength
          : op.sv !== undefined && Number.isFinite(op.sv)
            ? -100 / clamp(op.sv, 0.1, 10)
            : existing.beatLength;
        const updated: TimingPointRow = {
          ...existing,
          beatLength: nextBeatLength,
          meter: wantUninherited && op.meter !== undefined ? Math.round(clamp(op.meter, 1, 16)) : existing.meter,
          sampleSet: op.sampleSet ?? existing.sampleSet,
          sampleIndex: op.sampleIndex !== undefined ? Math.round(clamp(op.sampleIndex, 0, 100)) : existing.sampleIndex,
          volume: op.volume !== undefined ? Math.round(clamp(op.volume, 5, 100)) : existing.volume,
          effects: nextEffects,
          raw: undefined,
        };
        updateTimingRow(existing, updated);
        data.timingPoints[existingIdx] = updated;
        noteFocus(existing.time);
        currentDiff.dirty = true;
        sim.currentTimingPointsChanged = true;
        currentDiff.changes.push(`更新 ${wantUninherited ? '红线' : '绿线'}（${Math.round(existing.time)}ms）`);
      } else {
        const cp = new ControlPoints(data.timingPoints);
        const baseTp = cp.timingPointAt(timeMs);
        const baseSample = cp.samplePointAt(timeMs);
        const inserted: TimingPointRow = {
          time: timeMs,
          beatLength: wantUninherited
            ? 60_000 / clamp(op.bpm ?? 120, 20, 1000)
            : -100 / clamp(op.sv ?? cp.svAt(timeMs), 0.1, 10),
          meter: wantUninherited ? Math.round(clamp(op.meter ?? baseTp.meter, 1, 16)) : baseTp.meter,
          sampleSet: op.sampleSet ?? baseSample.sampleSet,
          sampleIndex:
            op.sampleIndex !== undefined ? Math.round(clamp(op.sampleIndex, 0, 100)) : baseSample.sampleIndex,
          volume: op.volume !== undefined ? Math.round(clamp(op.volume, 5, 100)) : baseSample.volume,
          uninherited: wantUninherited,
          effects: (op.kiai !== undefined ? op.kiai : cp.kiaiAt(timeMs)) ? 1 : 0,
        };
        addTimingRow(inserted);
        data.timingPoints.push(inserted);
        data.timingPoints.sort(compareTimingPoints);
        noteFocus(timeMs);
        currentDiff.dirty = true;
        sim.currentTimingPointsChanged = true;
        currentDiff.changes.push(`新增 ${wantUninherited ? '红线' : '绿线'}（${timeMs}ms）`);
      }
      continue;
    }

    sim.warnings.push('十云已停用摆物件与修改物件几何功能，请切到编辑器手动操作');
  }

  return sim;
}

export interface MapsetToolsSimulationResult {
  preview: MapsetToolsPreview;
  currentTimingPoints?: readonly TimingPointRow[];
  currentTimingPointsChanged?: boolean;
  currentChangedObjects?: readonly HitObject[];
}

export async function previewMapsetToolsProposal(params: {
  proposal: MapsetToolsProposal;
  beatmap: EditorBeatmapData;
  difficultySet: DifficultySet | null;
  projectId: string | null;
  assetStore: ProjectAssetStore;
  formatVersion: number;
  sampleMap: Record<string, string>;
  selectedIds: readonly string[];
  editMode: 'sound' | 'objects';
  liveReadOnly: boolean;
  beatDivisor?: number;
}): Promise<MapsetToolsSimulationResult> {
  if (params.liveReadOnly) {
    return {
      preview: {
        canApply: false,
        blockedReason: 'live_readonly',
        blockedMessage: '当前处于协同直播观看模式，无法直接修改房主的谱面。',
        requiresObjectEditing: false,
        affectedDifficulties: [],
        affectedObjectCount: 0,
        warnings: [],
        focusTimeMs: null,
      },
    };
  }

  const diffs = await loadWorkingDiffs({
    beatmapData: params.beatmap,
    difficultySet: params.difficultySet,
    projectId: params.projectId,
    assetStore: params.assetStore,
    formatVersion: params.formatVersion,
    sampleMap: params.sampleMap,
  });

  const sim = simulateOperations(diffs, params.proposal.operations, {
    selectedIds: params.selectedIds,
    beatDivisor: params.beatDivisor,
  });

  const affectedDifficulties: MapsetToolsAffectedDiff[] = sim.diffs
    .filter((d) => d.dirty && d.changes.length > 0)
    .map((d) => ({
      id: d.id,
      version: d.version,
      isCurrent: d.isCurrent,
      isRaw: d.isRaw,
      changes: d.changes,
    }));

  const warnings = [...(params.proposal.warnings ?? []), ...sim.warnings];

  if (affectedDifficulties.length === 0) {
    return {
      preview: {
        canApply: false,
        blockedReason: 'no_changes',
        blockedMessage: warnings[0] || '检查后没有需要实际写入的改动。',
        requiresObjectEditing: sim.requiresObjectEditing,
        affectedDifficulties: [],
        affectedObjectCount: 0,
        warnings,
        focusTimeMs: sim.focusTimeMs,
      },
    };
  }

  if (sim.requiresObjectEditing && params.editMode === 'sound') {
    return {
      preview: {
        canApply: false,
        blockedReason: 'sound_mode_locked',
        blockedMessage: '包含时间轴对齐（Snap）修改，当前处于「音效专注模式」，请先切换到「物件编辑模式」。',
        requiresObjectEditing: true,
        affectedDifficulties,
        affectedObjectCount: sim.affectedObjectIds.size,
        warnings,
        focusTimeMs: sim.focusTimeMs,
      },
    };
  }

  const currentBeatmap = sim.diffs.find(d => d.isCurrent)?.beatmap;
  const timingRowsMatch = (a: readonly TimingPointRow[], b: readonly TimingPointRow[]): boolean => {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
      const ra = a[i];
      const rb = b[i];
      if (
        ra.time !== rb.time ||
        ra.beatLength !== rb.beatLength ||
        ra.meter !== rb.meter ||
        ra.sampleSet !== rb.sampleSet ||
        ra.sampleIndex !== rb.sampleIndex ||
        ra.volume !== rb.volume ||
        ra.uninherited !== rb.uninherited ||
        ra.effects !== rb.effects
      ) {
        return false;
      }
    }
    return true;
  };
  const currentTimingPointsChanged = Boolean(
    sim.currentTimingPointsChanged &&
      currentBeatmap &&
      !timingRowsMatch(params.beatmap.timingPoints, currentBeatmap.timingPoints),
  );
  const beforeObjectsById =
    currentBeatmap && sim.affectedObjectIds.size > 0
      ? new Map(params.beatmap.hitObjects.map((obj) => [obj.id, obj]))
      : null;
  const changedObjects =
    currentBeatmap && beforeObjectsById
      ? currentBeatmap.hitObjects.filter((obj) => {
          if (!sim.affectedObjectIds.has(obj.id)) return false;
          const before = beforeObjectsById.get(obj.id);
          return !before || JSON.stringify(before) !== JSON.stringify(obj);
        })
      : [];
  const currentChangedObjects = changedObjects.length > 0 ? changedObjects : undefined;

  return {
    currentTimingPoints: currentBeatmap?.timingPoints,
    currentTimingPointsChanged,
    currentChangedObjects,
    preview: {
      canApply: true,
      requiresObjectEditing: sim.requiresObjectEditing,
      affectedDifficulties,
      affectedObjectCount: sim.affectedObjectIds.size,
      warnings,
      focusTimeMs: sim.focusTimeMs,
    },
  };
}

export interface MapsetToolsRollbackRecord {
  token: MapsetToolsRollbackToken;
  projectId: string | null;
  currentDiffId: string;
  currentHistoryUsed: boolean;
  revisionAfterCurrent: number;
  previousDifficultySet: DifficultySet | null;
  otherDiffSnapshots: { diffId: string; before: StoredDifficulty; after: StoredDifficulty }[];
}

export async function applyMapsetToolsProposal(params: {
  proposal: MapsetToolsProposal;
  isCurrent?: () => boolean;
  beatmap: EditorBeatmap;
  history: EditorHistory;
  difficultySet: DifficultySet | null;
  projectId: string | null;
  assetStore: ProjectAssetStore;
  formatVersion: number;
  sampleMap: Record<string, string>;
  selectedIds: readonly string[];
  editMode: 'sound' | 'objects';
  liveReadOnly: boolean;
  beatDivisor?: number;
  onDifficultySetUpdate?: (nextSet: DifficultySet) => void;
  onBackgroundRefresh?: (nextBg: string | undefined) => Promise<void> | void;
}): Promise<{ result: MapsetToolsApplyResult; rollbackRecord?: MapsetToolsRollbackRecord }> {
  if (params.liveReadOnly) {
    return { result: { ok: false, error: '当前处于协同直播观看模式，不能改谱面。' } };
  }

  const diffs = await loadWorkingDiffs({
    beatmapData: params.beatmap.data,
    difficultySet: params.difficultySet,
    projectId: params.projectId,
    assetStore: params.assetStore,
    formatVersion: params.formatVersion,
    sampleMap: params.sampleMap,
  });

  const sim = simulateOperations(diffs, params.proposal.operations, {
    liveBeatmap: params.beatmap,
    selectedIds: params.selectedIds,
    beatDivisor: params.beatDivisor,
  });

  if (sim.requiresObjectEditing && params.editMode === 'sound') {
    return { result: { ok: false, error: '当前处于「音效专注模式」，请先切到「物件编辑模式」再应用时间轴对齐。' } };
  }

  const dirtyDiffs = sim.diffs.filter((d) => d.dirty && d.changes.length > 0);
  if (dirtyDiffs.length === 0) {
    return { result: { ok: false, error: sim.warnings[0] || '没有需要实际应用的变更。' } };
  }

  const previousDifficultySet = params.difficultySet ? structuredClone(params.difficultySet) : null;
  const otherDiffSnapshots: { diffId: string; before: StoredDifficulty; after: StoredDifficulty; initialStored?: StoredDifficulty }[] = [];

  if (params.projectId) {
    for (const d of dirtyDiffs) {
      if (d.isCurrent) continue;
      const before = await params.assetStore.loadDifficulty(params.projectId, d.id).catch(() => null);
      if (!before) throw new Error('无法读取难度快照，修改未应用。');
      if (d.initialStored && JSON.stringify(before) !== JSON.stringify(d.initialStored)) {
        throw new Error('其他难度在预览后发生了并发修改，请重新预览后再应用。');
      }
      const after: StoredDifficulty = d.isRaw
        ? { kind: 'raw', text: d.rawText! }
        : { kind: 'beatmap', beatmap: d.beatmap!, formatVersion: d.formatVersion, sampleMap: d.sampleMap };
      otherDiffSnapshots.push({
        diffId: d.id,
        before: structuredClone(before),
        after,
        initialStored: d.initialStored,
      });
    }
  }

  let currentHistoryUsed = false;
  const revBeforeCurrent = params.history.revision;
  const written: typeof otherDiffSnapshots = [];
  try {
    for (const snapshot of otherDiffSnapshots) {
      if (params.isCurrent?.() === false) throw new Error('谱面或选区已变化，请重新预览。');
      const latest = await params.assetStore.loadDifficulty(params.projectId!, snapshot.diffId).catch(() => null);
      if (!latest) throw new Error('无法读取难度快照，修改未应用。');
      if (snapshot.initialStored && JSON.stringify(latest) !== JSON.stringify(snapshot.initialStored)) {
        throw new Error('其他难度在预览后发生了并发修改，请重新预览后再应用。');
      }
      await params.assetStore.saveDifficulty(params.projectId!, snapshot.diffId, snapshot.after);
      written.push(snapshot);
    }
    if (params.isCurrent?.() === false) throw new Error('谱面或选区已变化，请重新预览。');
    if (sim.currentCommands.length > 0) {
      params.history.begin(params.proposal.title);
      try {
        params.history.executeBatch(sim.currentCommands);
      } finally {
        params.history.end();
      }
      currentHistoryUsed = params.history.revision !== revBeforeCurrent;
    }
  } catch (error) {
    const recovery = await Promise.allSettled(
      written.map(async (snapshot) => {
        const cur = await params.assetStore.loadDifficulty(params.projectId!, snapshot.diffId).catch(() => null);
        if (!cur || JSON.stringify(cur) !== JSON.stringify(snapshot.after)) return;
        await params.assetStore.saveDifficulty(params.projectId!, snapshot.diffId, snapshot.before);
      }),
    );
    if (recovery.some((result) => result.status === 'rejected')) {
      throw new Error('批量写入失败，部分难度恢复失败。');
    }
    throw error;
  }

  if (!currentHistoryUsed && otherDiffSnapshots.length === 0) {
    return { result: { ok: false, error: '没有需要实际应用的变更。' } };
  }

  const revisionAfterCurrent = params.history.revision;

  if (params.difficultySet && (sim.sharedMetadataChanged || dirtyDiffs.some((d) => d.changes.some((c) => c.includes('元数据'))))) {
    const nextEntries = params.difficultySet.entries.map((entry) => {
      const updated = sim.diffs.find((d) => d.id === entry.id);
      if (!updated || updated.isRaw || !updated.beatmap) return entry;
      return {
        ...entry,
        version: updated.beatmap.metadata.version,
        objectCount: updated.beatmap.hitObjects.length,
        filename: osuExportFilename(updated.beatmap.metadata),
      };
    });
    params.onDifficultySetUpdate?.({ ...params.difficultySet, entries: nextEntries });
  }

  if (!currentHistoryUsed) {
    params.history.markUnsaved();
  }

  if (sim.backgroundChanged) {
    await params.onBackgroundRefresh?.(params.beatmap.data.events.background);
  }

  const token: MapsetToolsRollbackToken = {
    id: `rb_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`,
    label: params.proposal.title,
    createdAt: Date.now(),
  };

  const summary = dirtyDiffs
    .map((d) => `「${d.version}」${d.changes.join('、')}`)
    .join('；');

  return {
    result: {
      ok: true,
      summary,
      affectedDiffCount: dirtyDiffs.length,
      rollbackToken: token,
      focusTimeMs: sim.focusTimeMs,
    },
    rollbackRecord: {
      token,
      projectId: params.projectId,
      currentDiffId: sim.diffs.find((d) => d.isCurrent)!.id,
      currentHistoryUsed,
      revisionAfterCurrent: currentHistoryUsed ? revisionAfterCurrent : params.history.revision,
      previousDifficultySet,
      otherDiffSnapshots,
    },
  };
}

export async function rollbackMapsetToolsRecord(params: {
  record: MapsetToolsRollbackRecord;
  beatmap: EditorBeatmap;
  history: EditorHistory;
  assetStore: ProjectAssetStore;
  onDifficultySetUpdate?: (nextSet: DifficultySet) => void;
  onBackgroundRefresh?: (nextBg: string | undefined) => Promise<void> | void;
}): Promise<{ ok: boolean; message: string }> {
  const { record, beatmap, history, assetStore, onDifficultySetUpdate, onBackgroundRefresh } = params;
  const prevBg = beatmap.data.events.background;

  if (history.revision !== record.revisionAfterCurrent || (record.currentHistoryUsed && !history.canUndo)) {
    return { ok: false, message: '当前难度已有后续修改或撤销不可用。' };
  }
  if (record.projectId) {
    for (const snap of record.otherDiffSnapshots) {
      const current = await assetStore.loadDifficulty(record.projectId, snap.diffId);
      if (JSON.stringify(current) !== JSON.stringify(snap.after)) {
        return { ok: false, message: '其他难度已有后续修改，无法安全撤销。' };
      }
    }
    const restored: typeof record.otherDiffSnapshots = [];
    try {
      for (const snap of record.otherDiffSnapshots) {
        const latest = await assetStore.loadDifficulty(record.projectId, snap.diffId);
        if (JSON.stringify(latest) !== JSON.stringify(snap.after)) {
          throw new Error('其他难度在撤销过程中发生了并发修改，已中止并恢复。');
        }
        await assetStore.saveDifficulty(record.projectId, snap.diffId, structuredClone(snap.before));
        restored.push(snap);
      }
      if (history.revision !== record.revisionAfterCurrent) throw new Error('撤销期间当前难度发生变化。');
    } catch (error) {
      const recovery = await Promise.allSettled(restored.map((snap) =>
        assetStore.saveDifficulty(record.projectId!, snap.diffId, snap.after)));
      if (recovery.some((result) => result.status === 'rejected')) {
        throw new Error('撤销失败，部分难度恢复失败。');
      }
      throw error;
    }
  }
  if (record.previousDifficultySet) {
    onDifficultySetUpdate?.(structuredClone(record.previousDifficultySet));
  }

  let currentWarning = '';
  if (record.currentHistoryUsed) {
    if (history.revision === record.revisionAfterCurrent && history.canUndo) {
      history.undo();
    } else if (history.revision !== record.revisionAfterCurrent) {
      currentWarning = '（其它难度已回滚；当前难度之后有手动修改，请按 Ctrl+Z 逐段撤销）';
    } else if (!history.canUndo) {
      currentWarning = '（当前处于音效专注模式，请切到物件编辑模式后再按 Ctrl+Z 撤销当前难度）';
    }
  } else if (record.otherDiffSnapshots.length > 0) {
    history.markUnsaved();
  }

  if (beatmap.data.events.background !== prevBg) {
    await onBackgroundRefresh?.(beatmap.data.events.background);
  }

  return {
    ok: true,
    message: `已撤销「${record.token.label}」${currentWarning}`,
  };
}

export function resolveSnapshotForOtherDiffs(
  base: EditorBeatmapData,
  shared: Pick<BeatmapMetadata, 'title' | 'titleUnicode' | 'artist' | 'artistUnicode' | 'source' | 'tags'>,
): EditorBeatmapData {
  return applySharedMetadataPatch(base, shared);
}

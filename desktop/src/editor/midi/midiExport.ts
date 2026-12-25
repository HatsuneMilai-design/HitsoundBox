import type {
  BeatmapSampleLayer,
  BeatmapSampleSource,
  EditorBeatmapData,
  HitObject,
  HitSoundFlags,
  SampleSetName,
  Slider,
  TimingPointRow,
} from '../beatmap/types';
import { sliderDuration } from '../objects/hitObject';
import { computeSliderPath } from '../objects/sliderPath';
import { parseOsu } from '../import/osuParser';
import type { StoredDifficulty } from '../beatmap/difficultySet';
import { loadMidiTrack, midiTrackKey } from './midiStore';
import { ControlPoints, effectiveTimingVolume } from '../beatmap/controlPoints';
import {
  BEATMAP_SAMPLE_NAMES,
  parseSampleFileKey,
  sampleFileKey,
  sampleLookupKeys,
  type BeatmapSampleName,
} from '../hitsound/beatmapSamples';
import { CONTROL_POINT_LENIENCY, effectiveBanks } from '../hitsound/eventTable';
import type { AudioContextLike } from '../audio/trackPlayer';
import { entryKeyUrl } from '@/lib/api';
import { getAudioBlob } from '@/lib/audioCache';
import { decodeAudioDataWithFallback, encodePcmWavBlob } from '@/lib/audio/wavFallback';
import { OFFICIAL_STABLE_SOUNDS, STABLE_BASE_URL } from '@/lib/officialStable';
import { COMPOSITE_EXPORT_SAMPLE_RATE, mixPcmTracks, resamplePcmChannels } from '../export/compositeAudioMerge';
import { chordStartTime, type PcmAudio } from './midiRender';
import { midiMixSignature, type MidiSynthMix } from './midiMixer';
import {
  collectExportableMidiNotes,
  isBuiltinMidiTimbre,
  type MidiCustomSample,
  type MidiNote,
  type MidiTrack,
  type ScheduledMidiNote,
} from './midiTrack';

export interface MidiExportReport {
  totalNotes: number;
  matchedNotes: number;
  unmatchedNotes: number;
  chordsRendered: number;
  anchorsApplied: number;
  mountAnchors: number;
  freeSlotAnchors: number;
  freeSlotFallbacks: number;
  skippedSpinners: number;
  skippedCustomSampleObjects: number;
  uniqueIndicesUsed: number[];
  warnings: string[];
}

export interface MidiExportInput {
  beatmap: EditorBeatmapData;
  track: MidiTrack;
  render: (
    notes: readonly (MidiNote & {
      timbre?: ScheduledMidiNote['timbre'];
      customSample?: MidiCustomSample;
      channelId?: string;
      mix?: MidiSynthMix;
    })[],
    anchorTime: number,
    base: PcmAudio | null,
  ) => Promise<PcmAudio>;
  loadBase: (
    bank: SampleSetName,
    name: BeatmapSampleName,
    customIndex: number,
    anchorTime: number,
  ) => Promise<PcmAudio | null>;
  loadExistingEmbedded?: (filename: string) => Promise<Uint8Array | null>;
  externalUsedIndices?: ReadonlySet<number>;
  loadLibrarySample?: (entryKey: string) => Promise<{ bytes: Uint8Array; ext: string } | null>;
  existingSampleFiles?: Readonly<Record<string, BeatmapSampleSource>>;
}

export interface MidiExportOutput {
  beatmap: EditorBeatmapData;
  files: Map<string, Uint8Array>;
  report: MidiExportReport;
}

const MATCH_TOLERANCE_MS = 10;

type AdditionFlag = 'whistle' | 'finish' | 'clap';

const FREE_SLOT_ORDER: readonly { flag: AdditionFlag; name: BeatmapSampleName }[] = [
  { flag: 'whistle', name: 'hitwhistle' },
  { flag: 'clap', name: 'hitclap' },
  { flag: 'finish', name: 'hitfinish' },
];

interface PlannedAnchor {
  objectIndex: number;
  nodeIndex: number | null;
  anchorTime: number;
  spanCount: number;
  spanDuration: number;
  notes: MidiNote[];
  mode: 'mount' | 'free-slot';
  wasFallback: boolean;
  targetBank: SampleSetName;
  targetName: BeatmapSampleName;
  slotFlag?: AdditionFlag;
  origCustomIndex: number;
  audioSignature: string;
  assignedIndex: number;
}

interface ExportAnchor {
  key: string;
  objectIndex: number;
  nodeIndex: number | null;
  time: number;
  spanCount: number;
  spanDuration: number;
  isSpinner: boolean;
  hasCustom: boolean;
}

// Entries are sorted by time and contain only the first original anchor at
// each timestamp. Just the neighbors of the insertion point can be nearest.
function nearestAnchor(index: readonly ExportAnchor[], time: number): ExportAnchor | undefined {
  let lo = 0, hi = index.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (index[mid].time < time) lo = mid + 1;
    else hi = mid;
  }
  const left = index[lo - 1], right = index[lo];
  const before = left ? time - left.time : Infinity;
  const after = right ? right.time - time : Infinity;
  if (!(Math.min(before, after) <= MATCH_TOLERANCE_MS)) return undefined;
  if (before !== after) return before < after ? left : right;
  // Equal distances must keep the original object / slider node order.
  if (left.objectIndex !== right.objectIndex) return left.objectIndex < right.objectIndex ? left : right;
  return (left.nodeIndex ?? -1) < (right.nodeIndex ?? -1) ? left : right;
}

function emptyReport(totalNotes = 0): MidiExportReport {
  return {
    totalNotes,
    matchedNotes: 0,
    unmatchedNotes: totalNotes,
    chordsRendered: 0,
    anchorsApplied: 0,
    mountAnchors: 0,
    freeSlotAnchors: 0,
    freeSlotFallbacks: 0,
    skippedSpinners: 0,
    skippedCustomSampleObjects: 0,
    uniqueIndicesUsed: [],
    warnings: [],
  };
}

function hasCustomSampleRefForNode(obj: HitObject, nodeIndex: number | null): boolean {
  if (obj.hitSample.sampleRef || obj.hitSample.rawFilename) return true;
  if (obj.kind === 'slider') {
    const idx = nodeIndex ?? 0;
    const nodeSet = (obj as Slider).edgeSets?.[idx] as
      | { sampleRef?: unknown; rawFilename?: unknown }
      | undefined;
    if (nodeSet && (nodeSet.sampleRef || nodeSet.rawFilename)) return true;
  }
  return false;
}

function additionsOfAnchor(obj: HitObject, nodeIndex: number | null): HitSoundFlags {
  if (obj.kind === 'slider') {
    return (obj as Slider).edgeSounds?.[nodeIndex ?? 0] ?? obj.hitSound;
  }
  return obj.hitSound;
}

function rawBanksOfAnchor(obj: HitObject, nodeIndex: number | null) {
  if (obj.kind === 'slider') {
    return (obj as Slider).edgeSets?.[nodeIndex ?? 0] ?? obj.hitSample;
  }
  return obj.hitSample;
}

function collectUsedIndices(
  beatmap: EditorBeatmapData,
  sampleFiles: Readonly<Record<string, BeatmapSampleSource>>,
): Set<number> {
  const used = new Set<number>();
  for (const key of Object.keys(sampleFiles)) {
    if (BEATMAP_SAMPLE_NAMES.some(name => name === key)) used.add(1);
    const parsed = parseSampleFileKey(key);
    if (parsed && parsed.index >= 1) used.add(parsed.index);
  }
  for (const tp of beatmap.timingPoints) {
    if (tp.sampleIndex >= 1) used.add(tp.sampleIndex);
  }
  for (const obj of beatmap.hitObjects) {
    if (obj.hitSample.customIndex >= 1) {
      used.add(obj.hitSample.customIndex);
    }
  }
  return used;
}

function allocateNextIndex(used: Set<number>): number {
  let idx = 1;
  while (used.has(idx)) idx += 1;
  used.add(idx);
  return idx;
}

function buildChordSignature(
  mode: 'mount' | 'free-slot',
  targetBank: SampleSetName,
  targetName: BeatmapSampleName,
  origCustomIndex: number,
  banks: ReturnType<typeof effectiveBanks>,
  notes: readonly (MidiNote & {
    timbre?: string;
    customSample?: MidiCustomSample;
    channelId?: string;
    mix?: MidiSynthMix;
  })[],
  anchorTime: number,
): string {
  const start = chordStartTime(notes, anchorTime);
  // Nonlinear strip processing (compression, tape saturation, soft limiter) depends on which notes
  // share a channel strip, independent of the channel names.
  const strips = new Map<string, number>();
  const timbreKeyOf = (n: { timbre?: string; customSample?: MidiCustomSample }): string =>
    n.timbre === 'custom' && n.customSample
      ? `custom:${n.customSample.id}@${n.customSample.rootNote}`
      : String(n.timbre ?? '');
  const body = [...notes]
    .sort((a, b) => a.time - b.time || a.pitch - b.pitch || timbreKeyOf(a).localeCompare(timbreKeyOf(b)))
    .map((n) => {
      const mix = midiMixSignature(n.mix);
      const id = n.channelId ?? '';
      const nonlinear = mix !== 'raw';
      if (nonlinear && !strips.has(id)) strips.set(id, strips.size);
      const group = nonlinear ? strips.get(id) : '';
      const relOffset = Math.round(n.time - start);
      const quantizedLen = Math.round(Math.max(0, n.length) / 10) * 10;
      return `${timbreKeyOf(n)}:${mix}:${group}:${relOffset}:${n.pitch}:${Math.round(n.velocity * 100)}:${quantizedLen}`;
    })
    .join(',');
  // Unrelated object flags or banks must not split identical exported samples when origCustomIndex === 0.
  const baseKey = origCustomIndex > 0 ? `${origCustomIndex}:${banks.normal}:${banks.addition}` : '0';
  return `${mode}|${targetBank}|${targetName}|${baseKey}|${body}`;
}

async function encodePcmToWavBytes(pcm: PcmAudio): Promise<Uint8Array> {
  const length = pcm.channels[0]?.length ?? 0;
  const blob = encodePcmWavBlob({
    sampleRate: pcm.sampleRate,
    channels: pcm.channels,
    length,
    isSilentPlaceholder: false,
  });
  return new Uint8Array(await blob.arrayBuffer());
}

function cloneNullSampleFiles(
  src: Readonly<Record<string, BeatmapSampleSource>> | undefined,
): Record<string, BeatmapSampleSource> {
  const out = Object.create(null) as Record<string, BeatmapSampleSource>;
  if (!src) return out;
  for (const [k, v] of Object.entries(src)) {
    if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
    out[k] = { ...v };
  }
  return out;
}

function createGreenLineFromWinner(
  winner: TimingPointRow | null,
  meter: number,
  general: EditorBeatmapData['general'],
  time: number,
  sampleIndex: number,
  sampleSetOverride?: SampleSetName,
): TimingPointRow {
  return {
    time,
    beatLength: winner && !winner.uninherited ? winner.beatLength : -100,
    meter: winner?.meter ?? meter,
    sampleSet: sampleSetOverride ?? winner?.sampleSet ?? general.sampleSet,
    sampleIndex,
    volume: winner?.volume ?? effectiveTimingVolume(general.sampleVolume ?? 100),
    uninherited: false,
    effects: winner?.effects ?? 0,
  };
}

export async function applyMidiTrackToExport(input: MidiExportInput): Promise<MidiExportOutput> {
  const { beatmap, track } = input;
  const files = new Map<string, Uint8Array>();

  const enabledNotes = track ? collectExportableMidiNotes(track) : [];
  if (!track || enabledNotes.length === 0) {
    return { beatmap, files, report: emptyReport(0) };
  }

  const report = emptyReport(enabledNotes.length);
  report.unmatchedNotes = 0;

  const sampleFiles = cloneNullSampleFiles({
    ...(input.existingSampleFiles ?? {}),
    ...(beatmap.sampleFiles ?? {}),
  });
  const origCp = new ControlPoints(beatmap.timingPoints.map(tp => ({ ...tp })));

  const anchors: ExportAnchor[] = [];
  for (let i = 0; i < beatmap.hitObjects.length; i++) {
    const obj = beatmap.hitObjects[i];
    if (obj.kind === 'slider') {
      const distance = obj.pixelLength ?? computeSliderPath(obj.curvePoints).distance;
      const duration = sliderDuration(obj, distance, beatmap.difficulty.sliderMultiplier, origCp);
      const spanCount = Math.max(1, obj.spanCount);
      const spanDuration = duration / spanCount;
      for (let nodeIndex = 0; nodeIndex <= spanCount; nodeIndex++) {
        anchors.push({
          key: `${i}:${nodeIndex}`,
          objectIndex: i,
          nodeIndex,
          time: obj.time + (nodeIndex * duration) / spanCount,
          spanCount,
          spanDuration,
          isSpinner: false,
          hasCustom: hasCustomSampleRefForNode(obj, nodeIndex),
        });
      }
    } else {
      anchors.push({
        key: `${i}:whole`,
        objectIndex: i,
        nodeIndex: null,
        time: obj.time,
        spanCount: 0,
        spanDuration: 0,
        isSpinner: obj.kind === 'spinner',
        hasCustom: hasCustomSampleRefForNode(obj, null),
      });
    }
  }

  const groupedNotes = new Map<string, { anchor: ExportAnchor; notes: ScheduledMidiNote[] }>();
  const skippedSpinnerObjects = new Set<number>();
  const skippedCustomObjects = new Set<number>();

  // Phase 1a: match each MIDI note to nearest playable anchor (circle or slider head/repeat/tail) within 10ms.
  const all: ExportAnchor[] = [], playable: ExportAnchor[] = [];
  for (const anchor of anchors.sort((a, b) => a.time - b.time)) {
    if (!Number.isFinite(anchor.time)) continue;
    if (all.at(-1)?.time !== anchor.time) all.push(anchor);
    if (!anchor.isSpinner && !anchor.hasCustom && playable.at(-1)?.time !== anchor.time) playable.push(anchor);
  }
  for (const note of enabledNotes) {
    const chosen = nearestAnchor(playable, note.time) ?? nearestAnchor(all, note.time);
    if (!chosen) {
      report.unmatchedNotes += 1;
      continue;
    }

    if (chosen.isSpinner) {
      report.unmatchedNotes += 1;
      skippedSpinnerObjects.add(chosen.objectIndex);
      continue;
    }

    if (chosen.hasCustom) {
      report.unmatchedNotes += 1;
      skippedCustomObjects.add(chosen.objectIndex);
      continue;
    }

    const bucket = groupedNotes.get(chosen.key);
    if (bucket) {
      bucket.notes.push(note);
    } else {
      groupedNotes.set(chosen.key, { anchor: chosen, notes: [note] });
    }
  }

  report.skippedSpinners = skippedSpinnerObjects.size;
  report.skippedCustomSampleObjects = skippedCustomObjects.size;

  if (report.skippedSpinners > 0) {
    report.warnings.push(`已跳过 ${report.skippedSpinners} 个转盘上的音符`);
  }
  if (report.skippedCustomSampleObjects > 0) {
    report.warnings.push(`已跳过 ${report.skippedCustomSampleObjects} 个含独立音效/自定义文件引用的物件`);
  }
  if (groupedNotes.size === 0) {
    return { beatmap, files, report };
  }

  // Phase 1b: plan anchors, modes, chord signatures, and custom indices before mutating.
  const usedIndices = collectUsedIndices(beatmap, sampleFiles);
  for (const index of input.externalUsedIndices ?? []) usedIndices.add(index);
  const signatureToIndex = new Map<string, number>();
  const candidates: PlannedAnchor[] = [];
  // Lookup companions in the original file table, before adding generated samples.
  const originals = { ...input.existingSampleFiles, ...beatmap.sampleFiles };
  // A MIDI switch can also govern nearby slider bodies. Scan their +6ms
  // windows in anchor order so unrelated sliders do not enter the slot key.
  const sliders = beatmap.hitObjects.filter(obj => obj.kind === 'slider').sort((a, b) => a.time - b.time);
  const bodyOffset = CONTROL_POINT_LENIENCY + 1;
  const bodyNames = ['sliderslide', 'slidertick', 'sliderwhistle'] as const;
  let firstSlider = 0;

  const sortedAnchors = [...groupedNotes.values()].sort(
    (a, b) =>
      a.anchor.time - b.anchor.time ||
      a.anchor.objectIndex - b.anchor.objectIndex ||
      (a.anchor.nodeIndex ?? -1) - (b.anchor.nodeIndex ?? -1),
  );

  for (const { anchor, notes } of sortedAnchors) {
    const obj = beatmap.hitObjects[anchor.objectIndex];
    const anchorTime = anchor.time;
    report.matchedNotes += notes.length;

    const samplePt = origCp.samplePointAt(anchorTime + CONTROL_POINT_LENIENCY, beatmap.general);
    const effBanks = effectiveBanks(rawBanksOfAnchor(obj, anchor.nodeIndex), samplePt);
    const origCustomIndex =
      obj.kind === 'slider'
        ? samplePt.sampleIndex
        : obj.hitSample.customIndex > 0
          ? obj.hitSample.customIndex
          : samplePt.sampleIndex;

    let mode: 'mount' | 'free-slot' = track.exportMode;
    let wasFallback = false;
    let targetName: BeatmapSampleName = track.mountName;
    let slotFlag: AdditionFlag | undefined;

    if (mode === 'free-slot') {
      const add = additionsOfAnchor(obj, anchor.nodeIndex);
      const pickedSlot = FREE_SLOT_ORDER.find((entry) => !add[entry.flag]);
      if (pickedSlot) {
        slotFlag = pickedSlot.flag;
        targetName = pickedSlot.name;
      } else {
        mode = 'mount';
        wasFallback = true;
        targetName = 'hitnormal';
      }
    }

    const requestedBank = wasFallback ? 'auto' : track.mountBank;
    const targetBank: SampleSetName =
      mode === 'free-slot'
        ? effBanks.addition
        : requestedBank === 'auto'
          ? targetName === 'hitnormal'
            ? effBanks.normal
            : effBanks.addition
          : requestedBank;

    const audioSignature = buildChordSignature(
      mode,
      targetBank,
      targetName,
      origCustomIndex,
      effBanks,
      notes,
      anchorTime,
    );

    while (firstSlider < sliders.length && sliders[firstSlider].time + bodyOffset < anchorTime) firstSlider++;
    const bodyGroups = new Set<string>();
    for (let i = firstSlider; i < sliders.length && sliders[i].time <= anchorTime; i++) {
      const slider = sliders[i];
      const origBody = origCp.samplePointAt(slider.time + bodyOffset, beatmap.general);
      const bodyBanks = effectiveBanks(slider.hitSample, origBody);
      if (origBody.sampleIndex <= 0) continue;
      const profile: string[] = [];
      for (const name of bodyNames) {
        const bank = name === 'sliderwhistle' ? bodyBanks.addition : bodyBanks.normal;
        const key = sampleLookupKeys(bank, name, origBody.sampleIndex).find(
          k => Object.prototype.hasOwnProperty.call(originals, k),
        );
        if (key !== undefined) profile.push(`${bank}:${name}:${JSON.stringify(originals[key])}`);
      }
      if (profile.length) bodyGroups.add(JSON.stringify(profile));
    }
    const slotSignature = JSON.stringify([audioSignature, [...bodyGroups].sort()]);
    let assignedIndex = signatureToIndex.get(slotSignature);
    if (assignedIndex === undefined) {
      assignedIndex = allocateNextIndex(usedIndices);
      signatureToIndex.set(slotSignature, assignedIndex);
    }

    candidates.push({
      objectIndex: anchor.objectIndex,
      nodeIndex: anchor.nodeIndex,
      anchorTime,
      spanCount: anchor.spanCount,
      spanDuration: anchor.spanDuration,
      notes,
      mode,
      wasFallback,
      targetBank,
      targetName,
      slotFlag,
      origCustomIndex,
      audioSignature,
      assignedIndex,
    });
  }

  const renderedAudio = new Map<string, Uint8Array>();
  const skippedSignatures = new Set<string>();
  for (const plan of candidates) {
    if (renderedAudio.has(plan.audioSignature) || skippedSignatures.has(plan.audioSignature)) continue;
    const base = plan.mode === 'mount'
      ? await input.loadBase(plan.targetBank, plan.targetName, plan.origCustomIndex, plan.anchorTime)
      : null;
    if (plan.mode === 'mount' && !base) {
      report.warnings.push(`${plan.anchorTime}ms 缺少挂载底音（${plan.targetBank}-${plan.targetName}）`);
    }
    const pcm = await input.render(plan.notes, plan.anchorTime, base);
    if (pcm.renderedNotes !== undefined && pcm.renderedNotes > 0 && pcm.renderedNotes < plan.notes.length) {
      report.warnings.push(`${plan.anchorTime}ms 的 MIDI 和弦仅渲染了 ${pcm.renderedNotes}/${plan.notes.length} 个音符`);
    }
    if (pcm.renderedNotes === 0 || !pcm.channels[0]?.length) {
      report.warnings.push(`${plan.anchorTime}ms 的 MIDI 和弦未能解码，已跳过`);
      skippedSignatures.add(plan.audioSignature);
      continue;
    }
    renderedAudio.set(plan.audioSignature, await encodePcmToWavBytes(pcm));
  }

  const plans = candidates.filter(plan => renderedAudio.has(plan.audioSignature));
  for (const plan of plans) {
    const sampleKey = sampleFileKey(plan.targetBank, plan.targetName, plan.assignedIndex);
    const filename = `${sampleKey}.wav`;
    if (files.has(filename)) continue;
    files.set(filename, renderedAudio.get(plan.audioSignature)!);
    sampleFiles[sampleKey] = { kind: 'embedded', filename };
  }
  report.mountAnchors = plans.filter(p => p.mode === 'mount').length;
  report.freeSlotAnchors = plans.length - report.mountAnchors;
  report.freeSlotFallbacks = plans.filter(p => p.wasFallback).length;
  if (report.freeSlotFallbacks) {
    report.warnings.push(`${report.freeSlotFallbacks} 处音符因 whistle/clap/finish 槽位已满，已自动混音挂载到 hitnormal`);
  }
  if (!plans.length) return { beatmap, files, report };
  const liveCp = new ControlPoints(beatmap.timingPoints);
  report.chordsRendered = renderedAudio.size;
  report.anchorsApplied = plans.length;
  report.uniqueIndicesUsed = [...new Set(plans.map((p) => p.assignedIndex))].sort((a, b) => a - b);

  const loadLibrary = input.loadLibrarySample ?? loadLibrarySample;
  const copyCompanions = async (
    eff: ReturnType<typeof effectiveBanks>, sourceIndex: number, destIndex: number,
    names: readonly BeatmapSampleName[], skip?: BeatmapSampleName,
  ) => {
    if (sourceIndex <= 0) return;
    for (const name of names) {
      if (name === skip) continue;
      const bank = name === 'hitnormal' || name === 'sliderslide' || name === 'slidertick' ? eff.normal : eff.addition;
      const dstKey = sampleFileKey(bank, name, destIndex);
      if (dstKey in sampleFiles) continue;
      for (const key of sampleLookupKeys(bank, name, sourceIndex)) {
        const entry = originals[key];
        if (!entry) continue;
        if (entry.kind === 'default' || entry.kind === 'composite') {
          sampleFiles[dstKey] = structuredClone(entry);
          break;
        }
        let source: { bytes: Uint8Array | null | undefined; ext: string } | null = null;
        try {
          source = entry.kind === 'library'
            ? await loadLibrary(entry.entryKey)
            : {
                bytes: await input.loadExistingEmbedded?.(entry.filename),
                ext: sampleExtension(entry.filename),
              };
        } catch {
          source = null;
        }
        if (!source?.bytes) {
          const label = entry.kind === 'library' ? entry.entryKey : entry.filename;
          const warning = `伴随样本加载失败，已跳过（${dstKey} ← ${label}）`;
          if (!report.warnings.includes(warning)) report.warnings.push(warning);
          continue;
        }
        const filename = dstKey + sampleExtension('.' + source.ext.replace(/^\./, ''));
        files.set(filename, source.bytes);
        sampleFiles[dstKey] = { kind: 'embedded', filename };
        break;
      }
    }
  };
  const companions = plans.map(plan => ({
    plan,
    banks: effectiveBanks(
      rawBanksOfAnchor(beatmap.hitObjects[plan.objectIndex], plan.nodeIndex),
      origCp.samplePointAt(plan.anchorTime + CONTROL_POINT_LENIENCY, beatmap.general),
    ),
  }));

  // Phase 2: apply mutations onto the cloned beatmap.
  beatmap.sampleFiles = sampleFiles;

  for (const plan of plans) {
    const obj = beatmap.hitObjects[plan.objectIndex];
    delete obj.raw;

    if (obj.kind === 'circle') {
      if (plan.mode === 'free-slot' && plan.slotFlag) {
        obj.hitSound = { ...obj.hitSound, [plan.slotFlag]: true };
        obj.hitSample = {
          ...obj.hitSample,
          additionSet: plan.targetBank,
          additionSetInherit: false,
          customIndex: 0,
        };
      } else {
        if (plan.targetName === 'hitnormal') {
          obj.hitSample = {
            ...obj.hitSample,
            normalSet: plan.targetBank,
            normalSetInherit: false,
            customIndex: 0,
          };
        } else {
          const flag = plan.targetName.slice(3) as AdditionFlag;
          obj.hitSound = { ...obj.hitSound, [flag]: true };
          obj.hitSample = {
            ...obj.hitSample,
            additionSet: plan.targetBank,
            additionSetInherit: false,
            customIndex: 0,
          };
        }
      }
      continue;
    }

    // Slider node mutation (ppy reads customIndex from timing lines for slider head/repeat/tail).
    const slider = obj as Slider;
    const nodeIdx = plan.nodeIndex ?? 0;
    const baseEdgeSound = slider.edgeSounds?.[nodeIdx] ?? { ...slider.hitSound };
    const baseEdgeSet = slider.edgeSets?.[nodeIdx] ?? { ...slider.hitSample };
    const nodeCount = Math.max(1, slider.spanCount) + 1;
    const nextEdgeSounds = Array.from({ length: nodeCount }, (_, i) => ({ ...(slider.edgeSounds?.[i] ?? slider.hitSound) }));
    const nextEdgeSets = Array.from({ length: nodeCount }, (_, i) => ({ ...(slider.edgeSets?.[i] ?? {
      normalSet: slider.hitSample.normalSet, normalSetInherit: slider.hitSample.normalSetInherit,
      additionSet: slider.hitSample.additionSet, additionSetInherit: slider.hitSample.additionSetInherit,
    }) }));

    if (plan.mode === 'free-slot' && plan.slotFlag) {
      nextEdgeSounds[nodeIdx] = { ...baseEdgeSound, [plan.slotFlag]: true };
      nextEdgeSets[nodeIdx] = {
        ...baseEdgeSet,
        additionSet: plan.targetBank,
        additionSetInherit: false,
      };
    } else if (plan.targetName === 'hitnormal') {
      nextEdgeSets[nodeIdx] = {
        ...baseEdgeSet,
        normalSet: plan.targetBank,
        normalSetInherit: false,
      };
    } else {
      const flag = plan.targetName.slice(3) as AdditionFlag;
      nextEdgeSounds[nodeIdx] = { ...baseEdgeSound, [flag]: true };
      nextEdgeSets[nodeIdx] = {
        ...baseEdgeSet,
        additionSet: plan.targetBank,
        additionSetInherit: false,
      };
    }
    slider.edgeSounds = nextEdgeSounds;
    slider.edgeSets = nextEdgeSets;
  }

  // Phase 3: emit on-demand green lines for sampleIndex switching across all timing-dependent events.
  const planByAnchorKey = new Map<string, PlannedAnchor>();
  for (const plan of plans) {
    planByAnchorKey.set(`${plan.objectIndex}:${plan.nodeIndex ?? 'whole'}`, plan);
  }

  interface SampleIndexEvent {
    time: number;
    queryTime: number;
    desiredIndex: number;
    isMidi: boolean;
  }

  const events: SampleIndexEvent[] = [];
  for (let i = 0; i < beatmap.hitObjects.length; i++) {
    const obj = beatmap.hitObjects[i];
    if (obj.kind === 'circle') {
      const plan = planByAnchorKey.get(`${i}:whole`);
      if (plan) {
        events.push({
          time: obj.time,
          queryTime: obj.time + CONTROL_POINT_LENIENCY,
          desiredIndex: plan.assignedIndex,
          isMidi: true,
        });
      } else if (obj.hitSample.customIndex === 0 && !hasCustomSampleRefForNode(obj, null)) {
        events.push({
          time: obj.time,
          queryTime: obj.time + CONTROL_POINT_LENIENCY,
          desiredIndex: origCp.samplePointAt(obj.time + CONTROL_POINT_LENIENCY, beatmap.general).sampleIndex,
          isMidi: false,
        });
      }
    } else if (obj.kind === 'slider') {
      const distance = obj.pixelLength ?? computeSliderPath(obj.curvePoints).distance;
      const duration = sliderDuration(obj, distance, beatmap.difficulty.sliderMultiplier, origCp);
      const spanCount = Math.max(1, obj.spanCount);
      for (let nodeIndex = 0; nodeIndex <= spanCount; nodeIndex++) {
        const nodeTime = obj.time + (nodeIndex * duration) / spanCount;
        const plan = planByAnchorKey.get(`${i}:${nodeIndex}`);
        events.push({
          time: nodeTime,
          queryTime: nodeTime + CONTROL_POINT_LENIENCY,
          desiredIndex: plan
            ? plan.assignedIndex
            : origCp.samplePointAt(nodeTime + CONTROL_POINT_LENIENCY, beatmap.general).sampleIndex,
          isMidi: !!plan,
        });
      }
    } else if (obj.kind === 'spinner') {
      if (obj.hitSample.customIndex === 0 && !hasCustomSampleRefForNode(obj, null)) {
        events.push({
          time: obj.endTime,
          queryTime: obj.endTime + CONTROL_POINT_LENIENCY,
          desiredIndex: origCp.samplePointAt(obj.endTime + CONTROL_POINT_LENIENCY, beatmap.general).sampleIndex,
          isMidi: false,
        });
      }
    }
  }

  events.sort((a, b) => a.time - b.time || (a.isMidi ? 0 : 1) - (b.isMidi ? 0 : 1));

  let lastProtectedQuery = -Infinity;
  let lastMidiQuery = -Infinity;
  for (const event of events) {
    const current = liveCp.samplePointAt(event.queryTime, beatmap.general).sampleIndex;
    if (current !== event.desiredIndex) {
      if (!event.isMidi && event.queryTime === lastMidiQuery) {
        // A MIDI anchor owns the query even when it reused the current index.
      } else {
        const liveWinner = liveCp.winnerRowAt(event.queryTime);
        const delayed =
          lastProtectedQuery >= event.time ||
          (liveWinner !== null && liveWinner.time > event.time && liveWinner.time <= event.queryTime);
        const lineTime = delayed ? event.queryTime : event.time;
        const existingGreen = beatmap.timingPoints
          .filter(tp => !tp.uninherited && tp.time === lineTime)
          .at(-1);
        if (existingGreen) {
          existingGreen.sampleIndex = event.desiredIndex;
          delete existingGreen.raw;
        } else {
          const origWinner = origCp.winnerRowAt(lineTime);
          const row = createGreenLineFromWinner(
            origWinner,
            origCp.timingPointAt(lineTime).meter,
            beatmap.general,
            lineTime,
            event.desiredIndex,
          );
          beatmap.timingPoints.push(row);
          liveCp.add(row);
        }
      }
    }
    if (event.isMidi) lastMidiQuery = event.queryTime;
    lastProtectedQuery = Math.max(lastProtectedQuery, event.queryTime);
  }

  const signatureIndices = new Set(report.uniqueIndicesUsed);
  const bodyIndices = new Set<number>();
  const hitNames = BEATMAP_SAMPLE_NAMES.filter(name => name.startsWith('hit'));
  // The body reads hitSample at +6, independently of edgeSets at +5. Resolve
  // after all switches, since a neighbouring anchor may own this query.
  for (const [i, obj] of beatmap.hitObjects.entries()) {
    if (obj.kind !== 'slider') continue;
    const query = obj.time + bodyOffset;
    const original = origCp.samplePointAt(query, beatmap.general);
    const actual = liveCp.samplePointAt(query, beatmap.general).sampleIndex;
    const head = planByAnchorKey.get(`${i}:0`)?.assignedIndex;
    // Keep the head's full companion group even when the body was restored.
    const banks = effectiveBanks(obj.hitSample, original);
    if (head !== undefined) {
      bodyIndices.add(head);
      await copyCompanions(banks, original.sampleIndex, head, bodyNames);
    }
    if (actual !== head && signatureIndices.has(actual)) {
      bodyIndices.add(actual);
      await copyCompanions(banks, original.sampleIndex, actual, bodyNames);
    }
  }
  for (const { plan, banks } of companions) {
    // Missing body samples (including index 0) must still fall back to the skin.
    const names = bodyIndices.has(plan.assignedIndex) ? hitNames : BEATMAP_SAMPLE_NAMES;
    await copyCompanions(banks, plan.origCustomIndex, plan.assignedIndex, names, plan.targetName);
  }

  beatmap.timingPoints.sort(
    (a, b) => a.time - b.time || (a.uninherited ? 0 : 1) - (b.uninherited ? 0 : 1),
  );

  return { beatmap, files, report };
}

function sampleExtension(filename: string): string {
  return /\.(wav|ogg|mp3)$/i.exec(filename)?.[0].toLowerCase() ?? '.wav';
}

async function loadLibrarySample(entryKey: string) {
  const url = entryKeyUrl(entryKey);
  if (!url) return null;
  try {
    const blob = await getAudioBlob(url, { maxBytes: 25 * 1024 * 1024 });
    return { bytes: new Uint8Array(await blob.arrayBuffer()), ext: sampleExtension(entryKey) };
  } catch {
    return null;
  }
}

export interface MultiDifficultyMidiInput extends Pick<MidiExportInput,
  'beatmap' | 'render' | 'loadLibrarySample' | 'loadExistingEmbedded' | 'externalUsedIndices'> {
  projectId: string | null;
  currentId: string;
  track: MidiTrack | null;
  otherDifficulties: readonly { id: string; mode: number; stored: StoredDifficulty }[];
  preload: (timbre: ScheduledMidiNote['timbre']) => Promise<unknown>;
  createLoadBase: (beatmap: EditorBeatmapData) => MidiExportInput['loadBase'];
}

export async function bakeMultiDifficultyMidi(input: MultiDifficultyMidiInput) {
  const maps = [{ id: input.currentId, beatmap: input.beatmap, track: input.track }];
  for (const { id, mode, stored } of input.otherDifficulties) {
    if (mode !== 0) continue;
    const beatmap = stored.kind === 'beatmap' ? stored.beatmap : parseOsu(stored.text).data;
    const key = midiTrackKey(input.projectId, id);
    maps.push({ id, beatmap, track: key ? await loadMidiTrack(key) : null });
  }
  const reserved = new Set(input.externalUsedIndices);
  const timbres = new Set<ScheduledMidiNote['timbre']>();
  for (const { beatmap, track } of maps) {
    for (const index of collectUsedIndices(beatmap, beatmap.sampleFiles)) reserved.add(index);
    if (track) {
      for (const note of collectExportableMidiNotes(track)) {
        if (isBuiltinMidiTimbre(note.timbre)) timbres.add(note.timbre);
      }
    }
  }
  for (const timbre of timbres) await input.preload(timbre);
  const files = new Map<string, Uint8Array>();
  const difficulties = new Map<string, MidiExportOutput>();
  const addedSampleFiles: Record<string, BeatmapSampleSource> = {};
  for (const { id, beatmap, track } of maps) {
    const clone = structuredClone(beatmap);
    if (id !== input.currentId) {
      // 以当前权威 sampleFiles 作为烘焙基线，防止过期兄弟快照通过伴随样本复制复活。
      clone.sampleFiles = structuredClone(input.beatmap.sampleFiles);
    }
    const output = track ? await applyMidiTrackToExport({
      beatmap: clone, track, render: input.render, loadBase: input.createLoadBase(clone),
      externalUsedIndices: reserved, loadLibrarySample: input.loadLibrarySample,
      loadExistingEmbedded: input.loadExistingEmbedded,
    }) : { beatmap: clone, files: new Map<string, Uint8Array>(), report: emptyReport() };
    for (const index of output.report.uniqueIndicesUsed) reserved.add(index);
    for (const [name, bytes] of output.files) files.set(name, bytes);
    difficulties.set(id, output);
    if (id !== input.currentId) {
      for (const [key, source] of Object.entries(output.beatmap.sampleFiles)) {
        if (!Object.hasOwn(input.beatmap.sampleFiles, key) && !Object.hasOwn(addedSampleFiles, key)) {
          addedSampleFiles[key] = source;
        }
      }
    }
  }
  return { difficulties, files, addedSampleFiles };
}

/** Create a cached base-hitsound PCM loader for MIDI chord mixing in .osz export. */
export function createMidiBaseSampleLoader(opts: {
  context: AudioContextLike;
  sampleFiles: Readonly<Record<string, BeatmapSampleSource>>;
  loadEmbeddedSample?: (filename: string) => Promise<Uint8Array | null>;
  resolveDefaultSampleUrl?: (bank: SampleSetName, name: string) => string | null;
}): MidiExportInput['loadBase'] {
  const pcmCache = new Map<string, Promise<PcmAudio | null>>();

  const loadFromUrl = async (url: string): Promise<PcmAudio | null> => {
    try {
      const blob = await getAudioBlob(url, { maxBytes: 10 * 1024 * 1024 });
      const ab = await blob.arrayBuffer();
      const decoded = await decodeAudioDataWithFallback(opts.context, ab, {
        allowSilentEmpty: false,
      });
      if (decoded.numberOfChannels <= 0 || decoded.duration <= 0) return null;
      const ch0 = new Float32Array(decoded.getChannelData(0));
      const ch1 = new Float32Array(
        decoded.numberOfChannels > 1 ? decoded.getChannelData(1) : ch0,
      );
      return { sampleRate: decoded.sampleRate, channels: [ch0, ch1] };
    } catch {
      return null;
    }
  };

  const loadLayerPcm = async (layer: BeatmapSampleLayer): Promise<PcmAudio | null> => {
    if (layer.kind === 'embedded' && opts.loadEmbeddedSample) {
      const bytes = await opts.loadEmbeddedSample(layer.filename);
      if (!bytes) return null;
      try {
        const ab = bytes.slice().buffer;
        const decoded = await decodeAudioDataWithFallback(opts.context, ab, {
          allowSilentEmpty: false,
        });
        if (decoded.numberOfChannels <= 0) return null;
        const ch0 = new Float32Array(decoded.getChannelData(0));
        const ch1 = new Float32Array(
          decoded.numberOfChannels > 1 ? decoded.getChannelData(1) : ch0,
        );
        return { sampleRate: decoded.sampleRate, channels: [ch0, ch1] };
      } catch {
        return null;
      }
    }
    if (layer.kind === 'library') {
      const url = entryKeyUrl(layer.entryKey);
      return url ? loadFromUrl(url) : null;
    }
    if (layer.kind === 'default') {
      const skinOrResolved = opts.resolveDefaultSampleUrl?.(layer.bank, layer.name);
      if (skinOrResolved) {
        const res = await loadFromUrl(skinOrResolved);
        if (res) return res;
      }
      const rel = `${layer.bank}/${layer.name}.wav`;
      if (OFFICIAL_STABLE_SOUNDS.some((s) => s.path === rel)) {
        return loadFromUrl(`${STABLE_BASE_URL}/${rel}`);
      }
    }
    return null;
  };

  return (bank, name, customIndex) => {
    const cacheKey = `${bank}|${name}|${customIndex}`;
    const cached = pcmCache.get(cacheKey);
    if (cached) return cached;

    const job = (async (): Promise<PcmAudio | null> => {
      if (customIndex > 0) {
        for (const lookup of sampleLookupKeys(bank, name, customIndex)) {
          const entry = opts.sampleFiles[lookup];
          if (!entry) continue;
          if (entry.kind === 'composite') {
            const pcms = (await Promise.all(entry.layers.map(loadLayerPcm))).filter(
              (p): p is PcmAudio => p !== null,
            );
            if (!pcms.length) continue;
            if (pcms.length === 1) return pcms[0];
            const tracks = pcms.map((p) => resamplePcmChannels(p.channels, p.sampleRate, COMPOSITE_EXPORT_SAMPLE_RATE));
            const mixed = mixPcmTracks(tracks);
            const ch0 = new Float32Array(mixed[0] ?? 0);
            const ch1 = mixed[1] ? new Float32Array(mixed[1]) : ch0;
            return { sampleRate: COMPOSITE_EXPORT_SAMPLE_RATE, channels: [ch0, ch1] };
          }
          const single = await loadLayerPcm(entry);
          if (single) return single;
        }
      }

      const rel = `${bank}/${name}.wav`;
      if (OFFICIAL_STABLE_SOUNDS.some((s) => s.path === rel)) {
        return loadFromUrl(`${STABLE_BASE_URL}/${rel}`);
      }
      return null;
    })();

    pcmCache.set(cacheKey, job);
    return job;
  };
}

export function formatMidiExportSummary(report: MidiExportReport): string | null {
  if (report.totalNotes === 0) return null;
  const parts = [
    `MIDI 导出：挂载 ${report.anchorsApplied} 处物件（${report.matchedNotes} 音符，生成 ${report.chordsRendered} 个采样）`,
  ];
  if (report.freeSlotFallbacks > 0) {
    parts.push(`${report.freeSlotFallbacks} 处空槽已满回退混音`);
  }
  if (report.unmatchedNotes > 0) {
    parts.push(`跳过 ${report.unmatchedNotes} 个未对齐/受限音符`);
  }
  return parts.join(' · ');
}

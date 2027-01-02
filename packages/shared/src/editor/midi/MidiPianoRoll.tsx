import { effectiveCanvasDpr, minCanvasFrameIntervalMs, observeCanvasBudget } from '../core/renderBudget';
import { confirmChannelDeletion } from './confirmChannelDeletion';
import * as React from 'react';
import {
  Activity,
  AudioWaveform,
  Download,
  Magnet,
  Music2,
  Plus,
  SlidersHorizontal,
  Trash2,
  Upload,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { APP_SELECT_CONTENT_ATTR, AppSelect } from '../../components/ui/app-select';
import { SOUND_ENTRY_DRAG_TYPE, decodeSoundEntryDrag } from '../../lib/soundEntryDrag';
import { usePresence } from '../../lib/usePresence';
import { MidiMixerPopover } from './MidiMixerPopover';
import { RAW_MIDI_MIX, isEffectiveRawMix } from './midiMixer';
import {
  MAX_MIDI_LENGTH_MS,
  MAX_MIDI_PITCH,
  MIN_MIDI_PITCH,
  addNote,
  addSynthChannel,
  getCachedGhostMidiNotes,
  getMidiNotesMaxLength,
  visibleMidiNotesBounds,
  getActiveMidiChannel,
  isBuiltinMidiTimbre,
  midiNoteName,
  notesAtX,
  renameSynthChannel,
  resolveMidiChannels,
  selectSynthChannel,
  setSynthChannelCustomRootNote,
  setSynthChannelMix,
  setSynthChannelTimbre,
  toggleSynthChannelEnabled,
  type BuiltinMidiTimbreId,
  type MidiExportMode,
  type MidiMountBank,
  type MidiMountName,
  type MidiNote,
  type MidiTimbreId,
  type MidiCustomSample,
  type MidiTrack,
} from './midiTrack';
import {
  MIDI_TIMBRE_CATALOG,
  type MidiTimbreDownloadState,
  getMidiTimbreCatalogItem,
  getMidiTimbreDisplayName,
} from './midiTimbres';
import {
  applyMarqueeSelection,
  applyNoteClickSelection,
  applyNoteOperation,
  captureNoteSnapshots,
  duplicateNotes,
  pruneSelection,
  resolveOperationTargets,
  type MidiNoteSnapshot,
} from './midiSelectionOps';
import {
  DEFAULT_ROW_HEIGHT,
  MIDI_ROW_COUNT,
  OBJECT_SNAP_THRESHOLD_PX,
  type MarqueeRect,
  type TimelineAlignmentRect,
  findNearestObjectSnapTime,
  hitTestNote,
  hitTestNotesInRect,
  isBlackKey,
  pitchToY,
  resolveAlignedTimeRange,
  resolveSnappedNoteLength,
  resolveSnappedNoteTime,
  timeToX,
  xToTime,
  yToPitch,
} from './pianoRollGeometry';
import { velocityFromLaneYStepped } from '../timeline/volumeLaneModel';
import './MidiPianoRoll.css';

export interface MidiSamplerStatusView {
  timbre: MidiTimbreId;
  effectiveTimbre: MidiTimbreId;
  state: 'idle' | 'loading' | 'ready' | 'fallback' | 'error';
  loadedCount: number;
  totalCount: number;
  message: string | null;
}

export interface MidiRollGridTick {
  time: number;
  level: number;
  color: string;
}

export type CustomTimbreDropTarget =
  | { mode: 'add' }
  | { mode: 'replace'; channelId: string };

export type CustomTimbreImportPayload =
  | { kind: 'library'; entryKey: string; name: string }
  | { kind: 'file'; file: File };

export interface MidiPianoRollProps {
  open: boolean;
  /** Whether the parent editor view is active (false pauses rAF under Keep-Alive). Defaults to true. */
  active?: boolean;
  track: MidiTrack;
  onTrackChange: (updater: (prev: MidiTrack) => MidiTrack) => void;
  onClose: () => void;
  samplerStatus: MidiSamplerStatusView;
  onAudition: (pitch: number, velocity: number, preview?: MidiCustomSample) => { release(): void };
  onStopAll?: () => void;
  getVisibleRange: () => { start: number; end: number };
  getTimelineRect?: () => TimelineAlignmentRect | null;
  onWheelSeek?: (e: WheelEvent) => void;
  getCurrentTime: () => number;
  isPlaying?: () => boolean;
  subscribeClock: (listener: () => void) => () => void;
  viewRev: number;
  getGridTicks: (t0: number, t1: number) => readonly MidiRollGridTick[];
  getObjectSnapTimes?: (t0: number, t1: number) => readonly number[];
  snapTime: (t: number) => number;
  getDefaultNoteLength: (t: number) => number;
  timbreStates?: Partial<Record<BuiltinMidiTimbreId, MidiTimbreDownloadState>>;
  onDownloadTimbre?: (timbre: BuiltinMidiTimbreId) => void;
  onDeleteTimbre?: (timbre: BuiltinMidiTimbreId) => void;
  onImportCustomTimbre?: (
    target: CustomTimbreDropTarget,
    payload: CustomTimbreImportPayload,
  ) => void | Promise<void>;
  importingCustomTimbre?: boolean;
}

const KEY_WHITE_LABELS = new Set([0]);
const TOTAL_ROLL_HEIGHT = MIDI_ROW_COUNT * DEFAULT_ROW_HEIGHT;
const DEFAULT_SCROLL_PITCH = 72; // Start centered cleanly around C4-C5
const MARQUEE_DRAG_THRESHOLD_PX = 5;
const MARQUEE_LONG_PRESS_MS = 180;
const ROOT_NOTE_OPTIONS = Array.from(
  { length: MAX_MIDI_PITCH - MIN_MIDI_PITCH + 1 },
  (_, idx) => MIN_MIDI_PITCH + idx,
);
const EDITOR_ARCHIVE_FILE_RE = /\.(hsb|osz|osu|osk)$/i;
const CUSTOM_AUDIO_FILE_RE = /\.(wav|ogg|mp3)$/i;
const OBJECT_SNAP_STORAGE_KEY = 'hsb.midi.objectSnapEnabled';

function readObjectSnapPref(): boolean {
  try {
    return typeof localStorage !== 'undefined' && localStorage.getItem(OBJECT_SNAP_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

function writeObjectSnapPref(enabled: boolean): void {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(OBJECT_SNAP_STORAGE_KEY, enabled ? '1' : '0');
    }
  } catch {
    // Ignore storage quota or private mode restrictions
  }
}

type PaintedRange = { start: number; end: number };

type RollDragState =
  | {
      kind: 'pending-empty';
      pressRange: PaintedRange | null;
      startX: number;
      startY: number;
      shiftKey: boolean;
      baseSelection: ReadonlySet<string>;
      longPressTimer: number | null;
    }
  | {
      kind: 'marquee';
      startX: number;
      startY: number;
      curX: number;
      curY: number;
      baseSelection: ReadonlySet<string>;
      mode: 'replace' | 'toggle';
    }
  | {
      kind: 'move';
      targetIds: string[];
      snapshots: MidiNoteSnapshot[];
      anchorId: string;
      anchorStartTime: number;
      anchorStartPitch: number;
      timeOffsetMs: number;
      lastDeltaTime: number;
      lastDeltaPitch: number;
      moved: boolean;
      collapseOnClick: boolean;
      voice: { release(): void } | null;
      preDragTrack: MidiTrack;
      preDragSelection: ReadonlySet<string>;
    }
  | {
      kind: 'resize';
      targetIds: string[];
      snapshots: MidiNoteSnapshot[];
      anchorId: string;
      anchorStartTime: number;
      anchorStartLength: number;
      moved: boolean;
      lastDeltaLength?: number;
      lastMinLength?: number;
      preDragTrack: MidiTrack;
      preDragSelection: ReadonlySet<string>;
    }
  | {
      kind: 'erase';
      lastDeletedId: string | null;
      preDragTrack: MidiTrack;
      preDragSelection: ReadonlySet<string>;
    };

type NoteDrag = Extract<RollDragState, { kind: 'move' | 'resize' }>;

interface MidiFrame {
  gridRect?: DOMRect;
  laneRect?: DOMRect;
  keysRect?: DOMRect;
  tl: TimelineAlignmentRect | null;
  nowTime: number;
  dur: number;
}

function syncCanvasSize(canvas: HTMLCanvasElement, rect: DOMRect): { w: number; h: number; dpr: number } | null {
  const w = Math.max(1, Math.floor(rect.width));
  const h = Math.max(1, Math.floor(rect.height));
  if (w <= 1 || h <= 1) return null;
  const dpr = effectiveCanvasDpr('midi');
  const pxW = Math.round(w * dpr);
  const pxH = Math.round(h * dpr);
  if (canvas.width !== pxW || canvas.height !== pxH) {
    canvas.width = pxW;
    canvas.height = pxH;
  }
  return { w, h, dpr };
}

function clampScrollTop(scrollTop: number, viewH: number): number {
  const maxScroll = Math.max(0, TOTAL_ROLL_HEIGHT - viewH);
  return Math.max(0, Math.min(maxScroll, scrollTop));
}

export const MidiPianoRoll: React.FC<MidiPianoRollProps> = (props) => {
  const presence = usePresence(props.open, 280);
  if (!presence.value) return null;
  return <MidiPianoRollContent {...props} />;
};

const MidiPianoRollContent: React.FC<MidiPianoRollProps> = ({
  open,
  active = true,
  track,
  onTrackChange,
  onClose,
  samplerStatus,
  onAudition,
  getVisibleRange,
  getTimelineRect,
  onWheelSeek,
  getCurrentTime,
  isPlaying,
  subscribeClock,
  viewRev,
  getGridTicks,
  getObjectSnapTimes,
  snapTime,
  getDefaultNoteLength,
  timbreStates,
  onDownloadTimbre,
  onDeleteTimbre,
  onImportCustomTimbre,
  importingCustomTimbre = false,
}) => {
  const layerRef = React.useRef<HTMLDivElement | null>(null);
  const rollAreaRef = React.useRef<HTMLDivElement | null>(null);
  const keysCanvasRef = React.useRef<HTMLCanvasElement | null>(null);
  const gridCanvasRef = React.useRef<HTMLCanvasElement | null>(null);
  const laneCanvasRef = React.useRef<HTMLCanvasElement | null>(null);
  const exportWrapRef = React.useRef<HTMLDivElement | null>(null);
  const mixerWrapRef = React.useRef<HTMLDivElement | null>(null);
  const fileInputRef = React.useRef<HTMLInputElement | null>(null);

  const [entered, setEntered] = React.useState(false);
  const [exportOpen, setExportOpen] = React.useState(false);
  const [mixerOpen, setMixerOpen] = React.useState(false);
  const [objectSnapEnabled, setObjectSnapEnabled] = React.useState<boolean>(() => readObjectSnapPref());
  const [dropTarget, setDropTarget] = React.useState<'none' | 'add' | { replaceId: string; name: string }>('none');

  React.useEffect(() => {
    const clearDrop = () => setDropTarget('none');
    window.addEventListener('dragend', clearDrop);
    window.addEventListener('blur', clearDrop);
    return () => {
      window.removeEventListener('dragend', clearDrop);
      window.removeEventListener('blur', clearDrop);
    };
  }, []);

  React.useEffect(() => {
    let raf2 = 0;
    const raf1 = requestAnimationFrame(() => {
      raf2 = requestAnimationFrame(() => setEntered(true));
    });
    return () => {
      cancelAnimationFrame(raf1);
      if (raf2) cancelAnimationFrame(raf2);
    };
  }, []);

  const visualState: 'entering' | 'open' | 'closed' = !open ? 'closed' : entered ? 'open' : 'entering';
  const channels = resolveMidiChannels(track);
  const activeChannel = getActiveMidiChannel(track);
  const activeNotes = activeChannel?.notes ?? [];
  const activeTimbre = activeChannel?.timbre ?? track.timbre;
  const activeMix = activeChannel?.mix ?? RAW_MIDI_MIX;
  const activeMixEnabled = Boolean(activeChannel && !isEffectiveRawMix(activeMix));

  const [selectedIds, setSelectedIds] = React.useState<ReadonlySet<string>>(() => new Set());
  const [selectionTrack, setSelectionTrack] = React.useState(track);
  if (selectionTrack !== track) {
    setSelectionTrack(track);
    if (selectedIds.size) {
      const next = pruneSelection(selectedIds, activeNotes);
      if (next.size !== selectedIds.size) setSelectedIds(next);
    }
  }
  const [editingChannelId, setEditingChannelId] = React.useState<string | null>(null);
  const [editingName, setEditingName] = React.useState('');
  const [hoverInfo, setHoverInfo] = React.useState<{
    pitch: number;
    noteId: string | null;
    part: 'body' | 'resize' | null;
    noteLengthMs?: number;
    selectedCount?: number;
  } | null>(null);
  const [cursorStyle, setCursorStyle] = React.useState<string>('default');
  const [laneReadout, setLaneReadout] = React.useState<{ x: number; y: number; pct: number; count: number } | null>(null);

  const scrollTopRef = React.useRef<number>((MAX_MIDI_PITCH - DEFAULT_SCROLL_PITCH) * DEFAULT_ROW_HEIGHT);
  const lastVelocityRef = React.useRef<number>(0.8);
  const rollDragRef = React.useRef<RollDragState | null>(null);
  const marqueeRectRef = React.useRef<MarqueeRect | null>(null);
  const objectSnapPreviewTimeRef = React.useRef<number | null>(null);
  const lastGridPointerClientRef = React.useRef<{ x: number; y: number } | null>(null);
  const keyAuditionRef = React.useRef<{ pitch: number; release(): void } | null>(null);
  const laneDraggingRef = React.useRef(false);
  const lanePreDragTrackRef = React.useRef<MidiTrack | null>(null);
  const laneResizerCleanupRef = React.useRef<(() => void) | null>(null);
  const altUsedRef = React.useRef(false);
  const paintedGridRangeRef = React.useRef<PaintedRange | null>(null);
  const paintedLaneRangeRef = React.useRef<PaintedRange | null>(null);
  const lastDrawAtRef = React.useRef(-Infinity);
  const projectDragRef = React.useRef<(drag: NoteDrag, frame: MidiFrame) => void>(() => {});
  const animLoopRafRef = React.useRef(0);
  const settleUntilRef = React.useRef(0);
  const forceDrawRef = React.useRef(true);
  const lastFrameSigRef = React.useRef('');
  const finishGridPointerRef = React.useRef<(commitClick: boolean) => void>(() => {});

  const latestPropsRef = React.useRef({
    open,
    active,
    track,
    onTrackChange,
    onClose,
    onAudition,
    getVisibleRange,
    getTimelineRect,
    onWheelSeek,
    getCurrentTime,
    isPlaying,
    getGridTicks,
    getObjectSnapTimes,
    objectSnapEnabled,
    snapTime,
    getDefaultNoteLength,
    selectedIds,
    hoverInfo,
  });
  React.useLayoutEffect(() => {
    latestPropsRef.current = {
      open,
      active,
      track,
      onTrackChange,
      onClose,
      onAudition,
      getVisibleRange,
      getTimelineRect,
      onWheelSeek,
      getCurrentTime,
      isPlaying,
      getGridTicks,
      getObjectSnapTimes,
      objectSnapEnabled,
      snapTime,
      getDefaultNoteLength,
      selectedIds,
      hoverInfo,
    };
  });

  const findObjectSnapAt = React.useCallback((rawTime: number, start: number, end: number, width: number): number | null => {
    const cur = latestPropsRef.current;
    if (!cur.objectSnapEnabled || !cur.getObjectSnapTimes || !(end > start) || !(width > 0)) return null;
    const padMs = Math.max(80, Math.ceil(((end - start) / width) * OBJECT_SNAP_THRESHOLD_PX) + 2);
    const candidates = cur.getObjectSnapTimes(start - padMs, end + padMs);
    const snapped = findNearestObjectSnapTime(rawTime, candidates, start, end, width);
    return snapped === null ? null : Math.max(0, snapped);
  }, []);

  const getRangeForCanvas = React.useCallback((rect: DOMRect, nowTime: number) => {
    const cur = latestPropsRef.current;
    const { start, end } = cur.getVisibleRange();
    return resolveAlignedTimeRange(nowTime, Math.max(1, end - start), rect, cur.getTimelineRect?.() ?? null);
  }, []);

  const measureFrame = React.useCallback((): MidiFrame => {
    const cur = latestPropsRef.current;
    const { start, end } = cur.getVisibleRange();
    return {
      nowTime: cur.getCurrentTime(),
      dur: Math.max(1, end - start),
      tl: cur.getTimelineRect?.() ?? null,
      gridRect: gridCanvasRef.current?.getBoundingClientRect(),
      laneRect: cur.track.laneVisible ? laneCanvasRef.current?.getBoundingClientRect() : undefined,
      keysRect: keysCanvasRef.current?.getBoundingClientRect(),
    };
  }, []);

  const computeFrameSignature = React.useCallback(({ nowTime, dur, tl, gridRect, laneRect, keysRect }: MidiFrame) => {
    const cur = latestPropsRef.current;
    const activeMidi = keyAuditionRef.current ? `k${keyAuditionRef.current.pitch}` : '';
    const marquee = marqueeRectRef.current;
    let selSig = '';
    if (cur.selectedIds.size > 0) {
      let first = '';
      for (const id of cur.selectedIds) {
        if (!first || id < first) first = id;
      }
      selSig = `${cur.selectedIds.size}:${first}`;
    }
    return [
      nowTime.toFixed(3),
      effectiveCanvasDpr('midi'),
      keysRect?.width, keysRect?.height,
      dur.toFixed(3),
      tl ? `${tl.left.toFixed(1)}:${tl.width.toFixed(1)}` : 'no-tl',
      gridRect ? `${gridRect.left.toFixed(1)}:${gridRect.width.toFixed(1)}:${gridRect.height.toFixed(1)}` : 'no-grid',
      laneRect ? `${laneRect.left.toFixed(1)}:${laneRect.width.toFixed(1)}:${laneRect.height.toFixed(1)}` : 'no-lane',
      scrollTopRef.current.toFixed(1),
      cur.track.activeChannelId ?? '',
      cur.track.channels
        ?.map((c) => `${c.id}:${c.enabled ? 1 : 0}:${c.notes.length}:${c.timbre}:${c.customSample?.id ?? ''}:${c.customSample?.rootNote ?? ''}`)
        .join(',') ?? '',
      cur.track.notes.length,
      cur.track.laneVisible ? 1 : 0,
      cur.track.laneHeight,
      cur.hoverInfo ? `${cur.hoverInfo.pitch}:${cur.hoverInfo.noteId ?? ''}:${cur.hoverInfo.part ?? ''}:${cur.hoverInfo.noteLengthMs ?? ''}:${cur.hoverInfo.selectedCount ?? ''}` : '',
      selSig,
      marquee ? `${marquee.x0.toFixed(1)},${marquee.y0.toFixed(1)},${marquee.x1.toFixed(1)},${marquee.y1.toFixed(1)}` : '',
      cur.objectSnapEnabled ? (objectSnapPreviewTimeRef.current?.toFixed(2) ?? 'none') : 'off',
      activeMidi,
    ].join('|');
  }, []);

  const drawAll = React.useCallback((frame: MidiFrame) => {
    const cur = latestPropsRef.current;
    const { nowTime, dur, tl, gridRect, keysRect, laneRect } = frame;
    const activeCh = getActiveMidiChannel(cur.track);
    const notes = activeCh?.notes ?? [];
    const ghostNotes = getCachedGhostMidiNotes(cur.track);
    const hover = cur.hoverInfo;
    const activeMidiPitches = keyAuditionRef.current ? new Set<number>([keyAuditionRef.current.pitch]) : new Set<number>();

    // 1. Draw piano keys column
    const keysCanvas = keysCanvasRef.current;
    if (keysCanvas && keysRect) {
      const size = syncCanvasSize(keysCanvas, keysRect);
      const ctx = size ? keysCanvas.getContext('2d') : null;
      if (size && ctx) {
        const scrollTop = clampScrollTop(scrollTopRef.current, size.h);
        scrollTopRef.current = scrollTop;
        ctx.save();
        ctx.scale(size.dpr, size.dpr);
        ctx.clearRect(0, 0, size.w, size.h);

        const pTop = Math.min(MAX_MIDI_PITCH, yToPitch(0, scrollTop, DEFAULT_ROW_HEIGHT) + 1);
        const pBottom = Math.max(MIN_MIDI_PITCH, yToPitch(size.h, scrollTop, DEFAULT_ROW_HEIGHT) - 1);

        for (let pitch = pTop; pitch >= pBottom; pitch--) {
          const y = pitchToY(pitch, scrollTop, DEFAULT_ROW_HEIGHT);
          const black = isBlackKey(pitch);
          const highlighted = hover?.pitch === pitch || activeMidiPitches.has(pitch);

          if (highlighted) {
            ctx.fillStyle = black ? 'rgba(255, 102, 171, 0.48)' : 'rgba(255, 102, 171, 0.28)';
          } else {
            ctx.fillStyle = black ? '#12101e' : '#e6e2f3';
          }
          ctx.fillRect(0, y, size.w, DEFAULT_ROW_HEIGHT);

          if (black) {
            ctx.fillStyle = 'rgba(255,255,255,0.06)';
            ctx.fillRect(0, y + DEFAULT_ROW_HEIGHT - 1, size.w * 0.68, 1);
          } else {
            ctx.fillStyle = 'rgba(15, 13, 25, 0.22)';
            ctx.fillRect(0, y + DEFAULT_ROW_HEIGHT - 1, size.w, 1);
          }

          if (KEY_WHITE_LABELS.has(pitch % 12) || activeMidiPitches.has(pitch)) {
            ctx.fillStyle = highlighted ? '#fff' : black ? '#f7d6e6' : '#3a3454';
            ctx.font = '600 11px ui-sans-serif, system-ui, sans-serif';
            ctx.textBaseline = 'middle';
            ctx.fillText(midiNoteName(pitch), size.w - 28, y + DEFAULT_ROW_HEIGHT * 0.52);
          }
        }
        ctx.restore();
      }
    }

    // 2. Draw main piano roll grid + notes
    const gridCanvas = gridCanvasRef.current;
    if (gridCanvas && gridRect) {
      const size = syncCanvasSize(gridCanvas, gridRect);
      const ctx = size ? gridCanvas.getContext('2d') : null;
      if (size && ctx) {
        const range = resolveAlignedTimeRange(nowTime, dur, gridRect, tl);
        paintedGridRangeRef.current = range;
        const { start, end } = range;
        const scrollTop = clampScrollTop(scrollTopRef.current, size.h);
        scrollTopRef.current = scrollTop;
        ctx.save();
        ctx.scale(size.dpr, size.dpr);
        ctx.clearRect(0, 0, size.w, size.h);

        const pTop = Math.min(MAX_MIDI_PITCH, yToPitch(0, scrollTop, DEFAULT_ROW_HEIGHT) + 1);
        const pBottom = Math.max(MIN_MIDI_PITCH, yToPitch(size.h, scrollTop, DEFAULT_ROW_HEIGHT) - 1);

        // Pitch lanes
        for (let pitch = pTop; pitch >= pBottom; pitch--) {
          const y = pitchToY(pitch, scrollTop, DEFAULT_ROW_HEIGHT);
          const black = isBlackKey(pitch);
          const isHoverRow = hover?.pitch === pitch;
          if (isHoverRow) {
            ctx.fillStyle = 'rgba(255, 102, 171, 0.1)';
          } else if (black) {
            ctx.fillStyle = 'rgba(8, 7, 15, 0.55)';
          } else if (pitch % 12 === 0) {
            ctx.fillStyle = 'rgba(255, 255, 255, 0.035)';
          } else {
            ctx.fillStyle = 'rgba(255, 255, 255, 0.014)';
          }
          ctx.fillRect(0, y, size.w, DEFAULT_ROW_HEIGHT);

          ctx.fillStyle = pitch % 12 === 0 ? 'rgba(255, 255, 255, 0.08)' : 'rgba(255, 255, 255, 0.03)';
          ctx.fillRect(0, y + DEFAULT_ROW_HEIGHT - 1, size.w, 1);
        }

        // Beat grid vertical ticks matching timeline
        const ticks = cur.getGridTicks(start, end);
        for (const tick of ticks) {
          const x = timeToX(tick.time, start, end, size.w);
          if (x < -1 || x > size.w + 1) continue;
          ctx.strokeStyle = tick.level === 0
            ? 'rgba(255, 255, 255, 0.22)'
            : tick.level === 1
              ? 'rgba(255, 255, 255, 0.12)'
              : tick.color;
          ctx.globalAlpha = tick.level <= 1 ? 1 : 0.22;
          ctx.lineWidth = tick.level === 0 ? 1.5 : 1;
          ctx.beginPath();
          ctx.moveTo(x + 0.5, 0);
          ctx.lineTo(x + 0.5, size.h);
          ctx.stroke();
        }
        ctx.globalAlpha = 1;

        // Ghost notes from other enabled synths (non-interactive background reference)
        const ghosts = visibleMidiNotesBounds(ghostNotes.notes, start, end, ghostNotes.maxLength);
        for (let i = ghosts.lo; i < ghosts.hi; i++) {
          const ghost = ghostNotes.notes[i];
          if (ghost.time + ghost.length < start || ghost.time > end) continue;
          const gy = pitchToY(ghost.pitch, scrollTop, DEFAULT_ROW_HEIGHT);
          if (gy + DEFAULT_ROW_HEIGHT < 0 || gy > size.h) continue;
          const gx0 = timeToX(ghost.time, start, end, size.w);
          const gx1 = timeToX(ghost.time + ghost.length, start, end, size.w);
          const gw = Math.max(6, gx1 - gx0);
          ctx.fillStyle = 'rgba(164, 152, 232, 0.2)';
          ctx.beginPath();
          ctx.roundRect(gx0, gy + 3, gw, DEFAULT_ROW_HEIGHT - 6, 3);
          ctx.fill();
          ctx.strokeStyle = 'rgba(202, 194, 255, 0.26)';
          ctx.lineWidth = 1;
          ctx.stroke();
        }

        // Notes
        const visible = visibleMidiNotesBounds(notes, start, end, getMidiNotesMaxLength(notes));
        for (let i = visible.lo; i < visible.hi; i++) {
          const note = notes[i];
          if (note.time + note.length < start || note.time > end) continue;
          const y = pitchToY(note.pitch, scrollTop, DEFAULT_ROW_HEIGHT);
          if (y + DEFAULT_ROW_HEIGHT < 0 || y > size.h) continue;

          const x0 = timeToX(note.time, start, end, size.w);
          const x1 = timeToX(note.time + note.length, start, end, size.w);
          const noteW = Math.max(6, x1 - x0);
          const noteY = y + 2;
          const noteH = DEFAULT_ROW_HEIGHT - 4;

          const isSelected = cur.selectedIds.has(note.id);
          const isHovered = hover?.noteId === note.id;
          const alpha = 0.42 + note.velocity * 0.55;

          ctx.fillStyle = isSelected
            ? `rgba(255, 134, 190, ${Math.min(1, alpha + 0.12)})`
            : `rgba(255, 102, 171, ${alpha})`;
          ctx.beginPath();
          ctx.roundRect(x0, noteY, noteW, noteH, 4);
          ctx.fill();

          ctx.strokeStyle = isSelected
            ? '#ffffff'
            : isHovered
              ? 'rgba(255, 214, 234, 0.92)'
              : 'rgba(255, 180, 218, 0.45)';
          ctx.lineWidth = isSelected ? 1.5 : 1;
          ctx.stroke();

          if (isHovered && hover?.part === 'resize') {
            ctx.save();
            ctx.shadowColor = 'rgba(255, 255, 255, 0.9)';
            ctx.shadowBlur = 6;
            ctx.fillStyle = '#ffffff';
            ctx.beginPath();
            ctx.roundRect(x0 + noteW - 4, noteY + 2, 4, Math.max(4, noteH - 4), 2);
            ctx.fill();
            ctx.restore();
          } else if (noteW >= 18) {
            ctx.fillStyle = 'rgba(255, 255, 255, 0.28)';
            ctx.fillRect(x0 + noteW - 3, noteY + 4, 1.5, Math.max(2, noteH - 8));
          }

          if (noteW >= 28) {
            ctx.save();
            ctx.beginPath();
            ctx.rect(x0 + 4, noteY, Math.max(0, noteW - 10), noteH);
            ctx.clip();
            ctx.fillStyle = 'rgba(18, 10, 22, 0.94)';
            ctx.font = '700 10.5px ui-sans-serif, system-ui, sans-serif';
            ctx.textBaseline = 'middle';
            ctx.fillText(midiNoteName(note.pitch), x0 + 6, noteY + noteH * 0.54);
            ctx.restore();
          }
        }

        // Object-timeline snap preview guide
        const objSnapTime = cur.objectSnapEnabled ? objectSnapPreviewTimeRef.current : null;
        if (objSnapTime !== null) {
          const snapX = timeToX(objSnapTime, start, end, size.w);
          if (snapX >= -4 && snapX <= size.w + 4) {
            ctx.fillStyle = 'rgba(255, 102, 171, 0.14)';
            ctx.fillRect(snapX - 3, 0, 6, size.h);
            ctx.strokeStyle = 'rgba(255, 102, 171, 0.72)';
            ctx.lineWidth = 1.5;
            ctx.beginPath();
            ctx.moveTo(snapX + 0.5, 0);
            ctx.lineTo(snapX + 0.5, size.h);
            ctx.stroke();
          }
        }

        // Playhead line
        const playX = timeToX(nowTime, start, end, size.w);
        if (playX >= 0 && playX <= size.w) {
          ctx.strokeStyle = 'rgba(255, 102, 171, 0.92)';
          ctx.lineWidth = 1.5;
          ctx.beginPath();
          ctx.moveTo(playX + 0.5, 0);
          ctx.lineTo(playX + 0.5, size.h);
          ctx.stroke();
        }

        const marquee = marqueeRectRef.current;
        if (marquee) {
          const rx = Math.min(marquee.x0, marquee.x1);
          const ry = Math.min(marquee.y0, marquee.y1);
          const rw = Math.abs(marquee.x1 - marquee.x0);
          const rh = Math.abs(marquee.y1 - marquee.y0);
          ctx.fillStyle = 'rgba(255, 102, 171, 0.14)';
          ctx.fillRect(rx, ry, rw, rh);
          ctx.strokeStyle = 'rgba(255, 134, 190, 0.9)';
          ctx.lineWidth = 1;
          ctx.strokeRect(rx + 0.5, ry + 0.5, Math.max(0, rw - 1), Math.max(0, rh - 1));
        }

        ctx.restore();
      }
    }

    // 3. Draw Vocaloid velocity lane
    const laneCanvas = laneCanvasRef.current;
    if (laneCanvas && laneRect) {
      const size = syncCanvasSize(laneCanvas, laneRect);
      const ctx = size ? laneCanvas.getContext('2d') : null;
      if (size && ctx) {
        const range = resolveAlignedTimeRange(nowTime, dur, laneRect, tl);
        paintedLaneRangeRef.current = range;
        const { start, end } = range;
        ctx.save();
        ctx.scale(size.dpr, size.dpr);
        ctx.clearRect(0, 0, size.w, size.h);

        // Subtle 50% & 80% horizontal guides
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.06)';
        ctx.lineWidth = 1;
        for (const frac of [0.25, 0.5, 0.75]) {
          const gy = Math.round(size.h * frac) + 0.5;
          ctx.beginPath();
          ctx.moveTo(0, gy);
          ctx.lineTo(size.w, gy);
          ctx.stroke();
        }

        const pad = 8;
        const usable = Math.max(8, size.h - pad * 2);
        const stems = visibleMidiNotesBounds(notes, start - 40, end + 40, 0);
        for (let i = stems.lo; i < stems.hi; i++) {
          const note = notes[i];
          const x = timeToX(note.time, start, end, size.w);
          const stemTop = size.h - pad - note.velocity * usable;
          const isSelected = cur.selectedIds.has(note.id);

          ctx.strokeStyle = isSelected ? '#ffb4d8' : 'rgba(255, 102, 171, 0.72)';
          ctx.lineWidth = 2.5;
          ctx.beginPath();
          ctx.moveTo(x, size.h - pad);
          ctx.lineTo(x, stemTop);
          ctx.stroke();

          ctx.fillStyle = isSelected ? '#ffffff' : '#ff7ab8';
          ctx.beginPath();
          ctx.arc(x, stemTop, 3.5, 0, Math.PI * 2);
          ctx.fill();
        }

        const objSnapTime = cur.objectSnapEnabled ? objectSnapPreviewTimeRef.current : null;
        if (objSnapTime !== null) {
          const snapX = timeToX(objSnapTime, start, end, size.w);
          if (snapX >= -2 && snapX <= size.w + 2) {
            ctx.strokeStyle = 'rgba(255, 102, 171, 0.48)';
            ctx.lineWidth = 1;
            ctx.beginPath();
            ctx.moveTo(snapX + 0.5, 0);
            ctx.lineTo(snapX + 0.5, size.h);
            ctx.stroke();
          }
        }

        const playX = timeToX(nowTime, start, end, size.w);
        if (playX >= 0 && playX <= size.w) {
          ctx.strokeStyle = 'rgba(255, 102, 171, 0.7)';
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.moveTo(playX + 0.5, 0);
          ctx.lineTo(playX + 0.5, size.h);
          ctx.stroke();
        }

        ctx.restore();
      }
    }
    forceDrawRef.current = false;
    lastFrameSigRef.current = computeFrameSignature(frame);
  }, [computeFrameSignature]);

  const stopAnimLoop = React.useCallback(() => {
    if (animLoopRafRef.current) cancelAnimationFrame(animLoopRafRef.current);
    animLoopRafRef.current = 0;
  }, []);

  const ensureAnimLoop = React.useCallback(() => {
    const cur = latestPropsRef.current;
    if (!cur.open || !cur.active || document.hidden || animLoopRafRef.current) return;
    const tick = (now: number) => {
      animLoopRafRef.current = 0;
      const latest = latestPropsRef.current;
      if (!latest.open || !latest.active || document.hidden) return;
      const drag = rollDragRef.current;
      const dragging = drag !== null || laneDraggingRef.current || laneResizerCleanupRef.current !== null;
      if (!dragging && now - lastDrawAtRef.current < minCanvasFrameIntervalMs('midi')) {
        animLoopRafRef.current = requestAnimationFrame(tick);
        return;
      }
      const frame = measureFrame();
      if (forceDrawRef.current || computeFrameSignature(frame) !== lastFrameSigRef.current) {
        if ((drag?.kind === 'move' || drag?.kind === 'resize') && drag.moved) projectDragRef.current(drag, frame);
        drawAll(frame);
        lastDrawAtRef.current = now;
      }
      if (!animLoopRafRef.current && (latest.isPlaying?.() || dragging || performance.now() < settleUntilRef.current)) {
        animLoopRafRef.current = requestAnimationFrame(tick);
      }
    };
    animLoopRafRef.current = requestAnimationFrame(tick);
  }, [computeFrameSignature, drawAll, measureFrame]);

  const scheduleDraw = React.useCallback(() => {
    forceDrawRef.current = true;
    ensureAnimLoop();
  }, [ensureAnimLoop]);

  const setSnapPreview = React.useCallback((time: number | null) => {
    if (objectSnapPreviewTimeRef.current === time) return;
    objectSnapPreviewTimeRef.current = time;
    scheduleDraw();
  }, [scheduleDraw]);

  // One projection from the original snapshots for pointer, viewport and release events.
  // A stationary press may preview a snap, but only a real drag can change the track.
  const updateNoteDragProjection = React.useCallback((drag: NoteDrag, frame?: MidiFrame) => {
    const cur = latestPropsRef.current;
    const canvas = gridCanvasRef.current;
    const ptr = lastGridPointerClientRef.current;
    if (!cur.open || !cur.active || !canvas) {
      setSnapPreview(null);
      return;
    }
    if (!ptr) return;
    const rect = frame?.gridRect ?? canvas.getBoundingClientRect();
    const width = Math.max(1, rect.width);
    const { start, end } = frame ? resolveAlignedTimeRange(frame.nowTime, frame.dur, rect, frame.tl)
      : getRangeForCanvas(rect, cur.getCurrentTime());
    const pointerTime = xToTime(ptr.x - rect.left, start, end, width);
    const pitch = yToPitch(ptr.y - rect.top, scrollTopRef.current, DEFAULT_ROW_HEIGHT);
    const { anchorId, anchorStartTime, targetIds, snapshots } = drag;
    if (drag.kind === 'resize') {
      const minLengthMs = Math.min(40, Math.max(20, Math.round(cur.getDefaultNoteLength(anchorStartTime) * 0.5)));
      const candidate = findObjectSnapAt(pointerTime, start, end, width);
      const snap = candidate !== null &&
        candidate >= anchorStartTime + minLengthMs &&
        candidate <= anchorStartTime + MAX_MIDI_LENGTH_MS ? candidate : null;
      setSnapPreview(snap);
      if (!drag.moved) return;
      const length = resolveSnappedNoteLength(anchorStartTime, pointerTime, cur.snapTime, minLengthMs, snap);
      const deltaLengthMs = length - drag.anchorStartLength;
      if (deltaLengthMs === drag.lastDeltaLength && minLengthMs === drag.lastMinLength) return;
      drag.lastDeltaLength = deltaLengthMs;
      drag.lastMinLength = minLengthMs;
      setHoverInfo({
        pitch: snapshots.find((s) => s.id === anchorId)?.pitch ?? pitch,
        noteId: anchorId,
        part: 'resize',
        noteLengthMs: length,
        selectedCount: targetIds.length,
      });
      cur.onTrackChange((prev) =>
        applyNoteOperation(prev, targetIds, { kind: 'resize', snapshots, deltaLengthMs, minLengthMs }),
      );
      return;
    }

    const rawStart = pointerTime - drag.timeOffsetMs;
    const earliest = snapshots.reduce((min, s) => Math.min(min, s.time), anchorStartTime);
    const candidate = findObjectSnapAt(rawStart, start, end, width);
    const snap = candidate !== null && candidate >= anchorStartTime - earliest ? candidate : null;
    setSnapPreview(snap);
    if (!drag.moved) return;
    const deltaTimeMs = resolveSnappedNoteTime(rawStart, cur.snapTime, snap) - anchorStartTime;
    const deltaPitch = pitch - drag.anchorStartPitch;
    const pitchChanged = deltaPitch !== drag.lastDeltaPitch;
    if (deltaTimeMs === drag.lastDeltaTime && !pitchChanged) return;
    drag.lastDeltaTime = deltaTimeMs;
    drag.lastDeltaPitch = deltaPitch;
    setHoverInfo({ pitch, noteId: anchorId, part: 'body', selectedCount: targetIds.length });
    cur.onTrackChange((prev) =>
      applyNoteOperation(prev, targetIds, { kind: 'move', snapshots, deltaTimeMs, deltaPitch }),
    );
    if (pitchChanged) {
      drag.voice?.release();
      drag.voice = cur.onAudition(pitch, lastVelocityRef.current);
    }
  }, [findObjectSnapAt, getRangeForCanvas, setHoverInfo, setSnapPreview]);

  React.useLayoutEffect(() => {
    projectDragRef.current = updateNoteDragProjection;
  }, [updateNoteDragProjection]);

  const bumpSettleLoop = React.useCallback(
    (ms = 380) => {
      const nowPerf = typeof performance !== 'undefined' ? performance.now() : Date.now();
      settleUntilRef.current = Math.max(settleUntilRef.current, nowPerf + ms);
      ensureAnimLoop();
    },
    [ensureAnimLoop],
  );

  const refreshObjectSnapPreview = React.useCallback(() => {
    const cur = latestPropsRef.current;
    const drag = rollDragRef.current;
    const ptr = lastGridPointerClientRef.current;
    const canvas = gridCanvasRef.current;
    if (drag?.kind === 'move' || drag?.kind === 'resize') {
      updateNoteDragProjection(drag);
      return;
    }
    let nextSnap: number | null = null;
    if (cur.open && cur.active && cur.objectSnapEnabled && !drag && !cur.isPlaying?.() && ptr && canvas) {
      const rect = canvas.getBoundingClientRect();
      const width = Math.max(1, rect.width);
      const x = ptr.x - rect.left;
      const y = ptr.y - rect.top;
      if (x >= 0 && x <= rect.width && y >= 0 && y <= rect.height) {
        const { start, end } = getRangeForCanvas(rect, cur.getCurrentTime());
        const ch = getActiveMidiChannel(cur.track);
        const notes = ch?.notes ?? [];
        const hit = hitTestNote(notes, x, y, {
          start,
          end,
          width,
          scrollTop: scrollTopRef.current,
          rowHeight: DEFAULT_ROW_HEIGHT,
        });
        if (!hit) {
          nextSnap = findObjectSnapAt(xToTime(x, start, end, width), start, end, width);
        }
      }
    }
    setSnapPreview(nextSnap);
  }, [findObjectSnapAt, getRangeForCanvas, setSnapPreview, updateNoteDragProjection]);

  // Draw on state / view updates
  React.useEffect(() => {
    refreshObjectSnapPreview();
    if (!track.laneVisible) paintedLaneRangeRef.current = null;
    if (!open || !active) {
      paintedGridRangeRef.current = null;
      paintedLaneRangeRef.current = null;
      stopAnimLoop();
      return;
    }
    scheduleDraw();
    if (isPlaying?.()) ensureAnimLoop();
  }, [scheduleDraw, ensureAnimLoop, stopAnimLoop, refreshObjectSnapPreview, track, hoverInfo, selectedIds, objectSnapEnabled, viewRev, open, active, isPlaying]);

  React.useEffect(() => {
    writeObjectSnapPref(objectSnapEnabled);
    if (!objectSnapEnabled && objectSnapPreviewTimeRef.current !== null) {
      objectSnapPreviewTimeRef.current = null;
      scheduleDraw();
    }
  }, [objectSnapEnabled, scheduleDraw]);

  // On-demand animation loop driven by clock events, playback, drag, and visibility/active gating
  React.useEffect(() => {
    if (!open || !active) {
      stopAnimLoop();
      return;
    }
    const onClockEvent = () => {
      refreshObjectSnapPreview();
      forceDrawRef.current = true;
      scheduleDraw();
      bumpSettleLoop(400);
    };
    const onVisibilityChange = () => {
      if (typeof document !== 'undefined' && document.hidden) {
        stopAnimLoop();
      } else if (latestPropsRef.current.open && latestPropsRef.current.active) {
        scheduleDraw();
        if (latestPropsRef.current.isPlaying?.()) ensureAnimLoop();
      }
    };
    const unsub = subscribeClock(onClockEvent);
    const unobserve = observeCanvasBudget(scheduleDraw);
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisibilityChange);
    }
    scheduleDraw();
    if (isPlaying?.() || rollDragRef.current) ensureAnimLoop();
    return () => {
      unsub();
      unobserve();
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibilityChange);
      }
      stopAnimLoop();
    };
  }, [open, active, subscribeClock, scheduleDraw, ensureAnimLoop, bumpSettleLoop, refreshObjectSnapPreview, stopAnimLoop, isPlaying]);

  // Native wheel routing: Ctrl/Cmd -> divisor (bubbles), Alt (+Shift) -> timeline seek, roll area -> vertical pitch scroll
  React.useEffect(() => {
    const layer = layerRef.current;
    if (!layer) return;
    const onWheel = (e: WheelEvent) => {
      if (e.ctrlKey || e.metaKey) return;
      if (e.altKey) {
        e.preventDefault();
        e.stopPropagation();
        altUsedRef.current = true;
        latestPropsRef.current.onWheelSeek?.(e);
        refreshObjectSnapPreview();
        bumpSettleLoop(380);
        return;
      }
      if (!e.shiftKey && e.target instanceof Node && rollAreaRef.current?.contains(e.target)) {
        e.preventDefault();
        e.stopPropagation();
        const canvas = gridCanvasRef.current ?? keysCanvasRef.current;
        const viewH = canvas?.getBoundingClientRect().height ?? 300;
        const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 100 : 1;
        scrollTopRef.current = clampScrollTop(scrollTopRef.current + e.deltaY * unit * 0.65, viewH);
        refreshObjectSnapPreview();
        scheduleDraw();
      }
    };
    layer.addEventListener('wheel', onWheel, { passive: false });
    return () => layer.removeEventListener('wheel', onWheel);
  }, [scheduleDraw, bumpSettleLoop, refreshObjectSnapPreview]);

  // Prevent releasing Alt after Alt+wheel or Alt+drag duplicate from focusing browser/OS menu bar
  React.useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Alt' && !e.repeat) altUsedRef.current = false;
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.key === 'Alt' && altUsedRef.current) {
        e.preventDefault();
        altUsedRef.current = false;
      }
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
    };
  }, []);

  // Multi-select keyboard shortcuts: Delete/Backspace batch delete, Ctrl/Cmd+A select all, Esc clear selection or close
  React.useEffect(() => {
    if (!open || !active) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target;
      if (target instanceof HTMLElement) {
        const tag = target.tagName;
        if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable) {
          return;
        }
        if (target.closest('[data-editor-modal]')) return;
      }
      const cur = latestPropsRef.current;

      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        const drag = rollDragRef.current;
        const hasMarquee = drag?.kind === 'marquee' || marqueeRectRef.current !== null;
        if (drag && drag.kind !== 'pending-empty' && drag.kind !== 'marquee') {
          finishGridPointerRef.current(false);
          scheduleDraw();
          return;
        }
        if (hasMarquee || cur.selectedIds.size > 0) {
          if (drag?.kind === 'pending-empty' && drag.longPressTimer !== null) {
            window.clearTimeout(drag.longPressTimer);
          }
          if (drag?.kind === 'pending-empty' || drag?.kind === 'marquee') {
            rollDragRef.current = null;
            marqueeRectRef.current = null;
          }
          setSelectedIds(new Set());
          scheduleDraw();
          return;
        }
        cur.onClose();
        return;
      }

      if (e.key === 'Delete' || e.key === 'Backspace') {
        // Swallow Delete/Backspace while the piano roll is open so hitobjects behind the overlay are never deleted.
        e.preventDefault();
        e.stopPropagation();
        if (cur.selectedIds.size > 0) {
          const targets = [...cur.selectedIds];
          const drag = rollDragRef.current;
          if ((drag?.kind === 'move' || drag?.kind === 'resize') && cur.selectedIds.has(drag.anchorId)) {
            if (drag.kind === 'move') drag.voice?.release();
            rollDragRef.current = null;
            objectSnapPreviewTimeRef.current = null;
            setCursorStyle('crosshair');
          }
          cur.onTrackChange((prev) => applyNoteOperation(prev, targets, { kind: 'delete' }));
          setSelectedIds(new Set());
          scheduleDraw();
        }
        return;
      }

      if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'a') {
        e.preventDefault();
        e.stopPropagation();
        const curCh = getActiveMidiChannel(cur.track);
        const curNotes = curCh?.notes ?? [];
        setSelectedIds(new Set(curNotes.map((n) => n.id)));
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [open, active, scheduleDraw]);

  // ResizeObserver for roll canvases
  React.useEffect(() => {
    const targets = [keysCanvasRef.current, gridCanvasRef.current, laneCanvasRef.current].filter(
      (el): el is HTMLCanvasElement => el !== null,
    );
    if (targets.length === 0 || typeof ResizeObserver === 'undefined') return;
    const obs = new ResizeObserver(() => scheduleDraw());
    for (const el of targets) obs.observe(el);
    return () => obs.disconnect();
  }, [scheduleDraw, track.laneVisible, track.laneHeight]);

  React.useEffect(
    () => () => {
      if (animLoopRafRef.current) {
        cancelAnimationFrame(animLoopRafRef.current);
        animLoopRafRef.current = 0;
      }
      laneResizerCleanupRef.current?.();
      laneResizerCleanupRef.current = null;
      const drag = rollDragRef.current;
      if (drag?.kind === 'pending-empty' && drag.longPressTimer !== null) {
        window.clearTimeout(drag.longPressTimer);
      }
    },
    [],
  );

  // Close export / mixer popovers on outside pointerdown (ignoring portaled Radix AppSelect menus)
  React.useEffect(() => {
    if (!exportOpen && !mixerOpen) return;
    const onDown = (e: PointerEvent) => {
      const target = e.target;
      const targetEl = target instanceof Element ? target : target instanceof Node ? target.parentElement : null;
      if (targetEl?.closest(`[${APP_SELECT_CONTENT_ATTR}], [data-radix-popper-content-wrapper]`)) return;
      if (exportOpen && exportWrapRef.current && (!(target instanceof Node) || !exportWrapRef.current.contains(target))) {
        setExportOpen(false);
      }
      if (mixerOpen && mixerWrapRef.current && (!(target instanceof Node) || !mixerWrapRef.current.contains(target))) {
        setMixerOpen(false);
      }
    };
    window.addEventListener('pointerdown', onDown, true);
    return () => window.removeEventListener('pointerdown', onDown, true);
  }, [exportOpen, mixerOpen]);

  // Piano keys column pointer handlers
  const handleKeyPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (e.button !== 0) return;
    const canvas = keysCanvasRef.current;
    if (!canvas) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    const rect = canvas.getBoundingClientRect();
    const y = e.clientY - rect.top;
    const pitch = yToPitch(y, scrollTopRef.current, DEFAULT_ROW_HEIGHT);
    const vel = Math.max(0.25, Math.min(1, 0.35 + ((e.clientX - rect.left) / Math.max(1, rect.width)) * 0.65));
    keyAuditionRef.current?.release();
    const voice = onAudition(pitch, vel);
    keyAuditionRef.current = { pitch, release: voice.release };
    scheduleDraw();
  };

  const handleKeyPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const canvas = keysCanvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const y = e.clientY - rect.top;
    const pitch = yToPitch(y, scrollTopRef.current, DEFAULT_ROW_HEIGHT);
    setHoverInfo((prev) => (prev?.pitch === pitch && !prev.noteId ? prev : { pitch, noteId: null, part: null }));
    if (keyAuditionRef.current && keyAuditionRef.current.pitch !== pitch && (e.buttons & 1) !== 0) {
      keyAuditionRef.current.release();
      const vel = Math.max(0.25, Math.min(1, 0.35 + ((e.clientX - rect.left) / Math.max(1, rect.width)) * 0.65));
      const voice = onAudition(pitch, vel);
      keyAuditionRef.current = { pitch, release: voice.release };
      scheduleDraw();
    }
  };

  const handleKeyPointerUp = () => {
    if (keyAuditionRef.current) {
      keyAuditionRef.current.release();
      keyAuditionRef.current = null;
      scheduleDraw();
    }
  };

  // Roll canvas pointer handlers
  const handleGridPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!activeChannel) return;
    const canvas = gridCanvasRef.current;
    if (!canvas) return;
    lastGridPointerClientRef.current = { x: e.clientX, y: e.clientY };
    const rect = canvas.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    const pressRange = isPlaying?.() ? paintedGridRangeRef.current : null;
    const { start, end } = pressRange ?? getRangeForCanvas(rect, getCurrentTime());
    const width = Math.max(1, rect.width);

    const hit = hitTestNote(activeNotes, x, y, {
      start,
      end,
      width,
      scrollTop: scrollTopRef.current,
      rowHeight: DEFAULT_ROW_HEIGHT,
    });

    if (e.button === 2) {
      e.preventDefault();
      e.currentTarget.setPointerCapture(e.pointerId);
      rollDragRef.current = {
        kind: 'erase',
        lastDeletedId: hit?.id ?? null,
        preDragTrack: track,
        preDragSelection: new Set(selectedIds),
      };
      ensureAnimLoop();
      if (hit) {
        const targets = resolveOperationTargets(selectedIds, hit.id, activeNotes);
        onTrackChange((prev) => applyNoteOperation(prev, targets, { kind: 'delete' }));
        setSelectedIds((prev) => {
          const next = new Set(prev);
          for (const id of targets) next.delete(id);
          return next;
        });
      }
      return;
    }

    if (e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);

    if (hit) {
      const targetNote = activeNotes.find((n) => n.id === hit.id);
      if (!targetNote) return;
      lastVelocityRef.current = targetNote.velocity;
      const preDragSelection = new Set(selectedIds);

      if (hit.part === 'resize') {
        const activeSel = selectedIds.has(targetNote.id) ? selectedIds : new Set([targetNote.id]);
        if (!selectedIds.has(targetNote.id)) {
          setSelectedIds(activeSel);
        }
        const targets = resolveOperationTargets(activeSel, targetNote.id, activeNotes);
        const snapshots = captureNoteSnapshots(activeNotes, targets);
        setCursorStyle('ew-resize');
        setHoverInfo({
          pitch: targetNote.pitch,
          noteId: targetNote.id,
          part: 'resize',
          noteLengthMs: targetNote.length,
          selectedCount: targets.length,
        });
        rollDragRef.current = {
          kind: 'resize',
          targetIds: targets,
          snapshots,
          anchorId: targetNote.id,
          anchorStartTime: targetNote.time,
          anchorStartLength: targetNote.length,
          moved: false,
          preDragTrack: track,
          preDragSelection,
        };
        updateNoteDragProjection(rollDragRef.current);
        ensureAnimLoop();
        return;
      }

      if (e.shiftKey || e.ctrlKey || e.metaKey) {
        const nextSel = applyNoteClickSelection(selectedIds, targetNote.id, true);
        setSelectedIds(nextSel);
        if (!nextSel.has(targetNote.id)) {
          return;
        }
        const targets = resolveOperationTargets(nextSel, targetNote.id, activeNotes);
        const snapshots = captureNoteSnapshots(activeNotes, targets);
        setCursorStyle('grabbing');
        const pointerTime = xToTime(x, start, end, width);
        const voice = onAudition(targetNote.pitch, targetNote.velocity);
        rollDragRef.current = {
          kind: 'move',
          targetIds: targets,
          snapshots,
          anchorId: targetNote.id,
          anchorStartTime: targetNote.time,
          anchorStartPitch: targetNote.pitch,
          timeOffsetMs: pointerTime - targetNote.time,
          lastDeltaTime: 0,
          lastDeltaPitch: 0,
          moved: false,
          collapseOnClick: false,
          voice,
          preDragTrack: track,
          preDragSelection,
        };
        updateNoteDragProjection(rollDragRef.current);
        ensureAnimLoop();
        return;
      }

      if (e.altKey) {
        altUsedRef.current = true;
        const targets = resolveOperationTargets(selectedIds, targetNote.id, activeNotes);
        const dup = duplicateNotes(track, targets);
        if (dup.createdNotes.length > 0) {
          const newAnchorId = dup.idMap.get(targetNote.id) ?? dup.createdNotes[0].id;
          const anchorNote =
            dup.createdNotes.find((n) => n.id === newAnchorId) ?? dup.createdNotes[0];
          const createdIds = dup.createdNotes.map((n) => n.id);
          const dupActiveNotes = getActiveMidiChannel(dup.track)?.notes ?? [];
          const snapshots = captureNoteSnapshots(dupActiveNotes, createdIds);
          onTrackChange(() => dup.track);
          setSelectedIds(new Set(createdIds));
          setCursorStyle('grabbing');
          const pointerTime = xToTime(x, start, end, width);
          const voice = onAudition(anchorNote.pitch, anchorNote.velocity);
          rollDragRef.current = {
            kind: 'move',
            targetIds: createdIds,
            snapshots,
            anchorId: anchorNote.id,
            anchorStartTime: anchorNote.time,
            anchorStartPitch: anchorNote.pitch,
            timeOffsetMs: pointerTime - anchorNote.time,
            lastDeltaTime: 0,
            lastDeltaPitch: 0,
            moved: false,
            collapseOnClick: false,
            voice,
            preDragTrack: track,
            preDragSelection,
          };
          updateNoteDragProjection(rollDragRef.current);
          ensureAnimLoop();
        }
        return;
      }

      const collapseOnClick = selectedIds.size > 1 && selectedIds.has(targetNote.id);
      const activeSel = selectedIds.has(targetNote.id) ? selectedIds : new Set([targetNote.id]);
      if (!selectedIds.has(targetNote.id)) {
        setSelectedIds(activeSel);
      }
      const targets = resolveOperationTargets(activeSel, targetNote.id, activeNotes);
      const snapshots = captureNoteSnapshots(activeNotes, targets);
      setCursorStyle('grabbing');
      const pointerTime = xToTime(x, start, end, width);
      const voice = onAudition(targetNote.pitch, targetNote.velocity);
      rollDragRef.current = {
        kind: 'move',
        targetIds: targets,
        snapshots,
        anchorId: targetNote.id,
        anchorStartTime: targetNote.time,
        anchorStartPitch: targetNote.pitch,
        timeOffsetMs: pointerTime - targetNote.time,
        lastDeltaTime: 0,
        lastDeltaPitch: 0,
        moved: false,
        collapseOnClick,
        voice,
        preDragTrack: track,
        preDragSelection,
      };
      updateNoteDragProjection(rollDragRef.current);
      ensureAnimLoop();
      return;
    }

    // Empty grid press: click adds a note; drag >= 5px or long-press >= 180ms starts marquee selection
    const baseSelection = new Set(selectedIds);
    const shiftKey = e.shiftKey;
    const longPressTimer = window.setTimeout(() => {
      const curDrag = rollDragRef.current;
      if (!curDrag || curDrag.kind !== 'pending-empty') return;
      objectSnapPreviewTimeRef.current = null;
      const mode: 'replace' | 'toggle' = curDrag.shiftKey ? 'toggle' : 'replace';
      rollDragRef.current = {
        kind: 'marquee',
        startX: curDrag.startX,
        startY: curDrag.startY,
        curX: curDrag.startX,
        curY: curDrag.startY,
        baseSelection: curDrag.baseSelection,
        mode,
      };
      marqueeRectRef.current = {
        x0: curDrag.startX,
        y0: curDrag.startY,
        x1: curDrag.startX,
        y1: curDrag.startY,
      };
      setCursorStyle('crosshair');
      if (mode === 'replace') {
        setSelectedIds(new Set());
      }
      scheduleDraw();
    }, MARQUEE_LONG_PRESS_MS);

    rollDragRef.current = {
      kind: 'pending-empty',
      pressRange,
      startX: x,
      startY: y,
      shiftKey,
      baseSelection,
      longPressTimer,
    };
    ensureAnimLoop();
  };

  const handleGridPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const canvas = gridCanvasRef.current;
    if (!canvas) return;
    const previous = lastGridPointerClientRef.current;
    lastGridPointerClientRef.current = { x: e.clientX, y: e.clientY };
    const drag = rollDragRef.current;
    if (drag?.kind === 'move' || drag?.kind === 'resize') {
      if (previous && (previous.x !== e.clientX || (drag.kind === 'move' && previous.y !== e.clientY))) {
        drag.moved = true;
      }
      setCursorStyle(drag.kind === 'resize' ? 'ew-resize' : 'grabbing');
      updateNoteDragProjection(drag);
      return;
    }
    const rect = canvas.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    const { start, end } = getRangeForCanvas(rect, getCurrentTime());
    const width = Math.max(1, rect.width);
    const pitch = yToPitch(y, scrollTopRef.current, DEFAULT_ROW_HEIGHT);

    if (drag) {
      if (drag.kind === 'pending-empty') {
        if (Math.hypot(x - drag.startX, y - drag.startY) >= MARQUEE_DRAG_THRESHOLD_PX) {
          if (drag.longPressTimer !== null) {
            window.clearTimeout(drag.longPressTimer);
          }
          objectSnapPreviewTimeRef.current = null;
          const mode: 'replace' | 'toggle' = drag.shiftKey ? 'toggle' : 'replace';
          const box: MarqueeRect = { x0: drag.startX, y0: drag.startY, x1: x, y1: y };
          rollDragRef.current = {
            kind: 'marquee',
            startX: drag.startX,
            startY: drag.startY,
            curX: x,
            curY: y,
            baseSelection: drag.baseSelection,
            mode,
          };
          marqueeRectRef.current = box;
          const hitIds = hitTestNotesInRect(activeNotes, box, {
            start,
            end,
            width,
            scrollTop: scrollTopRef.current,
            rowHeight: DEFAULT_ROW_HEIGHT,
          });
          setSelectedIds(applyMarqueeSelection(drag.baseSelection, hitIds, mode));
          setCursorStyle('crosshair');
          scheduleDraw();
        }
        return;
      }

      if (drag.kind === 'marquee') {
        objectSnapPreviewTimeRef.current = null;
        drag.curX = x;
        drag.curY = y;
        const box: MarqueeRect = { x0: drag.startX, y0: drag.startY, x1: x, y1: y };
        marqueeRectRef.current = box;
        const hitIds = hitTestNotesInRect(activeNotes, box, {
          start,
          end,
          width,
          scrollTop: scrollTopRef.current,
          rowHeight: DEFAULT_ROW_HEIGHT,
        });
        setSelectedIds(applyMarqueeSelection(drag.baseSelection, hitIds, drag.mode));
        setHoverInfo({ pitch, noteId: null, part: null });
        scheduleDraw();
        return;
      }

      if (drag.kind === 'erase') {
        objectSnapPreviewTimeRef.current = null;
        const hit = hitTestNote(activeNotes, x, y, {
          start,
          end,
          width,
          scrollTop: scrollTopRef.current,
          rowHeight: DEFAULT_ROW_HEIGHT,
        });
        if (hit && hit.id !== drag.lastDeletedId) {
          drag.lastDeletedId = hit.id;
          onTrackChange((prev) => applyNoteOperation(prev, [hit.id], { kind: 'delete' }));
          setSelectedIds((prev) => {
            if (!prev.has(hit.id)) return prev;
            const next = new Set(prev);
            next.delete(hit.id);
            return next;
          });
        }
        return;
      }
    }

    const hit = hitTestNote(activeNotes, x, y, {
      start,
      end,
      width,
      scrollTop: scrollTopRef.current,
      rowHeight: DEFAULT_ROW_HEIGHT,
    });
    const rawTime = xToTime(x, start, end, width);
    const nextSnapPreview = hit ? null : findObjectSnapAt(rawTime, start, end, width);
    if (objectSnapPreviewTimeRef.current !== nextSnapPreview) {
      objectSnapPreviewTimeRef.current = nextSnapPreview;
      scheduleDraw();
    }
    const hitNote = hit?.part === 'resize' ? activeNotes.find((n) => n.id === hit.id) : undefined;
    setHoverInfo({
      pitch,
      noteId: hit?.id ?? null,
      part: hit?.part ?? null,
      noteLengthMs: hitNote?.length,
    });
    setCursorStyle(hit?.part === 'resize' ? 'ew-resize' : hit?.part === 'body' ? 'grab' : 'crosshair');
  };

  const finishGridPointer = (commitClick: boolean, event?: React.PointerEvent<HTMLCanvasElement>) => {
    const drag = rollDragRef.current;
    if (!drag) return;
    if (commitClick && (drag.kind === 'move' || drag.kind === 'resize') && drag.moved) {
      if (event) lastGridPointerClientRef.current = { x: event.clientX, y: event.clientY };
      updateNoteDragProjection(drag);
    }
    rollDragRef.current = null;

    if (drag.kind === 'pending-empty') {
      if (drag.longPressTimer !== null) {
        window.clearTimeout(drag.longPressTimer);
      }
      if (!commitClick) {
        objectSnapPreviewTimeRef.current = null;
        scheduleDraw();
        return;
      }
      const canvas = gridCanvasRef.current;
      if (!canvas) return;
      const rect = canvas.getBoundingClientRect();
      const width = Math.max(1, rect.width);
      const { start, end } = drag.pressRange ?? getRangeForCanvas(rect, getCurrentTime());
      const rawTime = xToTime(drag.startX, start, end, width);
      const objSnap = findObjectSnapAt(rawTime, start, end, width);
      const snappedT = resolveSnappedNoteTime(rawTime, snapTime, objSnap);
      const pitch = yToPitch(drag.startY, scrollTopRef.current, DEFAULT_ROW_HEIGHT);
      const existing = activeNotes.find((n) => n.pitch === pitch && Math.abs(n.time - snappedT) < 1);
      if (existing) {
        objectSnapPreviewTimeRef.current = null;
        setSelectedIds(new Set([existing.id]));
        const voice = onAudition(existing.pitch, existing.velocity);
        window.setTimeout(() => voice.release(), 180);
        setCursorStyle('crosshair');
        scheduleDraw();
        return;
      }
      const defaultLen = Math.max(40, Math.round(getDefaultNoteLength(snappedT)));
      const vel = lastVelocityRef.current;

      let createdNote: MidiNote | null = null;
      onTrackChange((prev) => {
        const curNotes = getActiveMidiChannel(prev)?.notes ?? prev.notes;
        if (curNotes.some((n) => n.pitch === pitch && Math.abs(n.time - snappedT) < 1)) {
          return prev;
        }
        const prevIds = new Set(curNotes.map((old) => old.id));
        const next = addNote(prev, {
          time: snappedT,
          length: defaultLen,
          pitch,
          velocity: vel,
        });
        const nextNotes = getActiveMidiChannel(next)?.notes ?? next.notes;
        createdNote = nextNotes.find((n) => !prevIds.has(n.id)) ?? null;
        return next;
      });

      if (createdNote) {
        const added = createdNote as MidiNote;
        setSelectedIds(new Set([added.id]));
        const voice = onAudition(added.pitch, added.velocity);
        window.setTimeout(() => voice.release(), 180);
      }
      objectSnapPreviewTimeRef.current = null;
      setCursorStyle('crosshair');
      scheduleDraw();
      return;
    }

    if (drag.kind === 'marquee') {
      objectSnapPreviewTimeRef.current = null;
      marqueeRectRef.current = null;
      if (!commitClick) {
        setSelectedIds(new Set(drag.baseSelection));
      }
      scheduleDraw();
      setCursorStyle('crosshair');
      return;
    }

    objectSnapPreviewTimeRef.current = null;
    if (drag.kind === 'move') {
      drag.voice?.release();
      if (!commitClick) {
        onTrackChange(() => drag.preDragTrack);
        setSelectedIds(new Set(drag.preDragSelection));
      } else if (drag.collapseOnClick && !drag.moved) {
        setSelectedIds(new Set([drag.anchorId]));
      }
    } else if (!commitClick) {
      // Roll back resize or erase drag on pointercancel / Escape
      onTrackChange(() => drag.preDragTrack);
      setSelectedIds(new Set(drag.preDragSelection));
    }

    scheduleDraw();
    setCursorStyle(drag.kind === 'resize' ? 'ew-resize' : drag.kind === 'move' ? 'grab' : 'crosshair');
  };
  React.useLayoutEffect(() => {
    finishGridPointerRef.current = finishGridPointer;
  });

  // Velocity lane drag handlers
  const applyVelocityAtPointer = (clientX: number, clientY: number, press = false) => {
    if (!activeChannel) return;
    const canvas = laneCanvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const x = clientX - rect.left;
    const y = clientY - rect.top;
    const pressRange = press && isPlaying?.() ? paintedLaneRangeRef.current : null;
    const { start, end } = pressRange ?? getRangeForCanvas(rect, getCurrentTime());
    const width = Math.max(1, rect.width);
    const msPerPx = (end - start) / width;
    const tolMs = Math.max(10, Math.abs(msPerPx) * 8);
    const targetTime = xToTime(x, start, end, width);
    const matched = notesAtX(activeNotes, targetTime, tolMs);
    if (matched.length === 0) {
      setLaneReadout(null);
      return;
    }

    const vel = velocityFromLaneYStepped(y, rect.height);
    const pct = Math.round(vel * 100);
    lastVelocityRef.current = vel;
    const hitsSelection = selectedIds.size > 0 && matched.some((n) => selectedIds.has(n.id));
    let targets: string[];
    if (hitsSelection) {
      targets = activeNotes.filter((n) => selectedIds.has(n.id)).map((n) => n.id);
    } else {
      let closest = matched[0];
      let bestDist = Math.abs(closest.time - targetTime);
      for (let i = 1; i < matched.length; i += 1) {
        const dist = Math.abs(matched[i].time - targetTime);
        if (dist <= bestDist) {
          bestDist = dist;
          closest = matched[i];
        }
      }
      targets = [closest.id];
    }
    setLaneReadout({
      x: Math.max(28, Math.min(rect.width - 42, x)),
      y: Math.max(12, Math.min(rect.height - 16, y)),
      pct,
      count: targets.length,
    });
    onTrackChange((prev) => applyNoteOperation(prev, targets, { kind: 'setVelocity', velocity: vel }));
  };

  const handleLanePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    lanePreDragTrackRef.current = track;
    laneDraggingRef.current = true;
    ensureAnimLoop();
    applyVelocityAtPointer(e.clientX, e.clientY, true);
  };

  const handleLanePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!laneDraggingRef.current) return;
    applyVelocityAtPointer(e.clientX, e.clientY);
  };

  const handleLanePointerUp = () => {
    laneDraggingRef.current = false;
    lanePreDragTrackRef.current = null;
    setLaneReadout(null);
  };

  const handleLanePointerCancel = () => {
    const pre = lanePreDragTrackRef.current;
    laneDraggingRef.current = false;
    lanePreDragTrackRef.current = null;
    setLaneReadout(null);
    if (pre) {
      onTrackChange(() => pre);
    }
  };

  const handleLaneResizerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    laneResizerCleanupRef.current?.();
    const startY = e.clientY;
    const startH = track.laneHeight;
    const onMove = (ev: PointerEvent) => {
      const nextH = Math.max(48, Math.min(220, Math.round(startH - (ev.clientY - startY))));
      onTrackChange((prev) => (prev.laneHeight === nextH ? prev : { ...prev, laneHeight: nextH }));
    };
    const cleanup = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', cleanup);
      window.removeEventListener('pointercancel', cleanup);
      if (laneResizerCleanupRef.current === cleanup) {
        laneResizerCleanupRef.current = null;
      }
    };
    laneResizerCleanupRef.current = cleanup;
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', cleanup);
    window.addEventListener('pointercancel', cleanup);
  };

  const statusTone =
    samplerStatus.state === 'error'
      ? 'error'
      : samplerStatus.state === 'fallback'
        ? 'warning'
        : 'normal';

  const statusLabel =
    samplerStatus.state === 'loading'
      ? '音色加载中…'
      : samplerStatus.state === 'error' || samplerStatus.state === 'fallback'
        ? samplerStatus.message ||
          (samplerStatus.state === 'error' ? '音色加载失败' : '已回退默认音色')
        : null;

  const activeTimbreInfo = getMidiTimbreCatalogItem(activeTimbre);
  const activeBuiltinTimbre = isBuiltinMidiTimbre(activeTimbre) ? activeTimbre : null;
  const activeTimbreState = activeBuiltinTimbre ? timbreStates?.[activeBuiltinTimbre] : undefined;
  const showDownloadBtn =
    activeChannel !== null &&
    activeBuiltinTimbre !== null &&
    !activeTimbreInfo.builtIn &&
    activeTimbreState !== undefined &&
    !activeTimbreState.installed &&
    Boolean(onDownloadTimbre);
  const showDeleteBtn =
    activeChannel !== null &&
    activeBuiltinTimbre !== null &&
    !activeTimbreInfo.builtIn &&
    activeTimbreState !== undefined &&
    activeTimbreState.installed &&
    !activeTimbreState.downloading &&
    Boolean(onDeleteTimbre);

  const isCustomSoundDrag = (e: React.DragEvent): boolean => {
    if (!onImportCustomTimbre) return false;
    const types = Array.from(e.dataTransfer.types ?? []);
    if (types.includes(SOUND_ENTRY_DRAG_TYPE)) return true;
    if (types.includes('Files') || e.dataTransfer.files.length > 0) {
      const files = Array.from(e.dataTransfer.files ?? []);
      if (files.length > 0 && files.some((f) => EDITOR_ARCHIVE_FILE_RE.test(f.name))) {
        return false;
      }
      return true;
    }
    return false;
  };

  const extractCustomImportPayload = (e: React.DragEvent): CustomTimbreImportPayload | null => {
    const types = Array.from(e.dataTransfer.types ?? []);
    if (types.includes(SOUND_ENTRY_DRAG_TYPE)) {
      const parsed = decodeSoundEntryDrag(e.dataTransfer.getData(SOUND_ENTRY_DRAG_TYPE));
      if (!parsed) return null;
      return { kind: 'library', entryKey: parsed.entryKey, name: parsed.name };
    }
    const files = Array.from(e.dataTransfer.files ?? []);
    if (files.length === 0 || files.some((f) => EDITOR_ARCHIVE_FILE_RE.test(f.name))) {
      return null;
    }
    const audioFile = files.find((f) => CUSTOM_AUDIO_FILE_RE.test(f.name)) ?? files[0];
    return audioFile ? { kind: 'file', file: audioFile } : null;
  };

  return (
    <div
      ref={layerRef}
      className="editor-midi-layer"
      data-testid="midi-piano-roll"
      data-midi-state={visualState}
      data-wheel-scroll="true"
      onDragOver={(e) => {
        if (!isCustomSoundDrag(e)) return;
        e.preventDefault();
        e.stopPropagation();
        e.dataTransfer.dropEffect = 'copy';
        if (dropTarget !== 'add') setDropTarget('add');
      }}
      onDragLeave={(e) => {
        if (!layerRef.current?.contains(e.relatedTarget as Node | null)) {
          setDropTarget('none');
        }
      }}
      onDrop={(e) => {
        setDropTarget('none');
        if (!isCustomSoundDrag(e)) return;
        const payload = extractCustomImportPayload(e);
        if (!payload) return;
        e.preventDefault();
        e.stopPropagation();
        if (!importingCustomTimbre) void onImportCustomTimbre?.({ mode: 'add' }, payload);
      }}
    >
      <div className="editor-midi-toolbar">
        <div className="editor-midi-toolbar-group">
          <div className="editor-midi-export-wrap" ref={exportWrapRef}>
            <button
              type="button"
              className={`editor-midi-btn ${exportOpen ? 'is-active' : ''}`}
              onClick={() => {
                setMixerOpen(false);
                setExportOpen((v) => !v);
              }}
              title="设置导出 .osz 时如何挂载 MIDI 钢琴音符"
            >
              <SlidersHorizontal size={13} />
              <span>{track.exportMode === 'mount' ? '混音挂载' : '空槽优先'}</span>
            </button>

            {exportOpen && (
              <div className="editor-midi-popover" data-testid="midi-export-popover">
                <div className="editor-midi-popover-label">导出挂载方式</div>
                <div className="editor-midi-seg">
                  <button
                    type="button"
                    className={`editor-midi-seg-btn ${track.exportMode === 'mount' ? 'is-active' : ''}`}
                    onClick={() =>
                      onTrackChange((prev) => ({ ...prev, exportMode: 'mount' as MidiExportMode }))
                    }
                  >
                    混音挂载
                  </button>
                  <button
                    type="button"
                    className={`editor-midi-seg-btn ${track.exportMode === 'free-slot' ? 'is-active' : ''}`}
                    onClick={() =>
                      onTrackChange((prev) => ({ ...prev, exportMode: 'free-slot' as MidiExportMode }))
                    }
                  >
                    空槽优先
                  </button>
                </div>

                {track.exportMode === 'mount' && (
                  <div className="editor-midi-mount-grid">
                    <div>
                      <div className="editor-midi-popover-label" style={{ marginBottom: 4 }}>
                        Bank
                      </div>
                      <AppSelect
                        value={track.mountBank}
                        onChange={(e) => {
                          const v = e.target.value as MidiMountBank;
                          onTrackChange((prev) => ({ ...prev, mountBank: v }));
                        }}
                        className="editor-midi-timbre-trigger"
                        aria-label="挂载音色组"
                      >
                        <option value="auto">自动跟随</option>
                        <option value="normal">Normal</option>
                        <option value="soft">Soft</option>
                        <option value="drum">Drum</option>
                      </AppSelect>
                    </div>
                    <div>
                      <div className="editor-midi-popover-label" style={{ marginBottom: 4 }}>
                        槽位
                      </div>
                      <AppSelect
                        value={track.mountName}
                        onChange={(e) => {
                          const v = e.target.value as MidiMountName;
                          onTrackChange((prev) => ({ ...prev, mountName: v }));
                        }}
                        className="editor-midi-timbre-trigger"
                        aria-label="挂载音效槽位"
                      >
                        <option value="hitnormal">hitnormal</option>
                        <option value="hitwhistle">hitwhistle</option>
                        <option value="hitfinish">hitfinish</option>
                        <option value="hitclap">hitclap</option>
                      </AppSelect>
                    </div>
                  </div>
                )}

                <p className="editor-midi-popover-hint">
                  {track.exportMode === 'mount'
                    ? '将钢琴和弦与指定目标现有音效混音后绑定至自定义序号。'
                    : '优先占用 whistle / clap / finish 空位单独输出，全满时自动混音挂载到 hitnormal。'}
                </p>
              </div>
            )}
          </div>

          <div className="editor-midi-export-wrap" ref={mixerWrapRef}>
            <button
              type="button"
              className={`editor-midi-btn ${mixerOpen ? 'is-active' : ''} ${activeMixEnabled ? 'is-mix-on' : ''}`}
              disabled={!activeChannel}
              data-testid="midi-mixer-btn"
              onClick={() => {
                setExportOpen(false);
                setMixerOpen((v) => !v);
              }}
              title={
                activeChannel
                  ? `调整「${activeChannel.name}」的合成器混音（柔化、滤波、混响、压缩与空间融合）`
                  : '请先添加一个合成器'
              }
            >
              <AudioWaveform size={13} />
              <span>混音</span>
              {activeMixEnabled && <span className="editor-midi-mixer-badge-dot" aria-hidden="true" />}
              {activeChannel && activeMix.bypass && (
                <span className="editor-midi-mixer-bypass-tag">原声</span>
              )}
            </button>

            {mixerOpen && activeChannel && (
              <MidiMixerPopover
                channelId={activeChannel.id}
                channelName={activeChannel.name}
                timbreLabel={getMidiTimbreDisplayName(activeTimbre, activeChannel.customSample)}
                mix={activeMix}
                onChange={(updater) =>
                  onTrackChange((prev) => setSynthChannelMix(prev, activeChannel.id, updater))
                }
              />
            )}
          </div>

          <button
            type="button"
            className={`editor-midi-btn is-icon ${objectSnapEnabled ? 'is-active' : ''}`}
            data-testid="midi-object-snap-btn"
            aria-pressed={objectSnapEnabled}
            aria-label={objectSnapEnabled ? '关闭物件时间轴吸附' : '开启物件时间轴吸附'}
            title={
              objectSnapEnabled
                ? '关闭物件时间轴吸附（已开启：靠近物件头/折返/尾自动对齐）'
                : '开启物件时间轴吸附（靠近物件头/折返/尾时自动对齐）'
            }
            onClick={() => setObjectSnapEnabled((v) => !v)}
          >
            <Magnet size={14} />
          </button>

          <button
            type="button"
            className={`editor-midi-btn is-icon ${track.laneVisible ? 'is-active' : ''}`}
            onClick={() =>
              onTrackChange((prev) => ({ ...prev, laneVisible: !prev.laneVisible }))
            }
            aria-label={track.laneVisible ? '隐藏力度条' : '显示力度条'}
            title={track.laneVisible ? '隐藏底部力度编辑条' : '显示底部力度编辑条'}
          >
            <Activity size={14} />
          </button>

          <button
            type="button"
            className={`editor-midi-btn is-icon ${track.muted ? 'is-muted' : ''}`}
            onClick={() => onTrackChange((prev) => ({ ...prev, muted: !prev.muted }))}
            aria-label={track.muted ? '取消静音 MIDI 音轨' : '静音 MIDI 音轨'}
            title={track.muted ? '取消静音' : '静音 MIDI 音轨'}
          >
            {track.muted ? <VolumeX size={14} /> : <Volume2 size={14} />}
          </button>

          {activeChannel && (
            <div className="editor-midi-timbre-wrap">
              <AppSelect
                value={activeTimbre}
                onChange={(e) => {
                  if (e.target.value === 'custom') return;
                  const next = e.target.value as BuiltinMidiTimbreId;
                  onTrackChange((prev) => setSynthChannelTimbre(prev, activeChannel.id, next));
                }}
                className="editor-midi-timbre-trigger"
                aria-label="MIDI 音色"
              >
                {activeTimbre === 'custom' && activeChannel.customSample && (
                  <option value="custom">自定义 · {activeChannel.customSample.name}</option>
                )}
                {MIDI_TIMBRE_CATALOG.map((item) => {
                  const st = timbreStates?.[item.id];
                  const suffix = item.builtIn
                    ? ' (内置)'
                    : st?.downloading
                      ? ` (${Math.round((st.progress ?? 0) * 100)}%)`
                      : st?.installed
                        ? ' (已下载)'
                        : ` (需下载 ${item.approxSizeMb.toFixed(1)}MB)`;
                  return (
                    <option key={item.id} value={item.id}>
                      {item.name}
                      {suffix}
                    </option>
                  );
                })}
              </AppSelect>
            </div>
          )}
          {activeChannel?.timbre === 'custom' && activeChannel.customSample && (
            <div
              className="editor-midi-root-wrap"
              title={
                activeChannel.customSample.detectedPitch != null
                  ? `自动识别基准音高：${midiNoteName(activeChannel.customSample.detectedPitch)}（可手动校准）`
                  : '未检出明显音高，默认按 C4 移调（可手动校准）'
              }
            >
              <span className="editor-midi-root-label">根音</span>
              <AppSelect
                value={String(activeChannel.customSample.rootNote)}
                onChange={(e) => {
                  const nextRoot = Number(e.target.value);
                  if (!Number.isFinite(nextRoot)) return;
                  onTrackChange((prev) => setSynthChannelCustomRootNote(prev, activeChannel.id, nextRoot));
                  const voice = onAudition(nextRoot, 0.78, { ...activeChannel.customSample!, rootNote: nextRoot });
                  window.setTimeout(() => voice.release(), 180);
                }}
                className="editor-midi-root-trigger"
                aria-label="自定义音色基准音高"
                data-testid="midi-custom-root-select"
              >
                {ROOT_NOTE_OPTIONS.map((p) => (
                  <option key={p} value={String(p)}>
                    {midiNoteName(p)}
                    {p === activeChannel.customSample?.detectedPitch ? ' (识别)' : ''}
                  </option>
                ))}
              </AppSelect>
            </div>
          )}
          {onImportCustomTimbre && (
            <>
              <input
                ref={fileInputRef}
                type="file"
                accept=".wav,.ogg,.mp3,audio/wav,audio/ogg,audio/mpeg"
                style={{ display: 'none' }}
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  e.target.value = '';
                  if (!file) return;
                  const target: CustomTimbreDropTarget = activeChannel
                    ? { mode: 'replace', channelId: activeChannel.id }
                    : { mode: 'add' };
                  if (!importingCustomTimbre) void onImportCustomTimbre(target, { kind: 'file', file });
                }}
              />
              <button
                type="button"
                className="editor-midi-btn"
                data-testid="midi-custom-import-btn"
                disabled={importingCustomTimbre}
                onClick={() => fileInputRef.current?.click()}
                title={
                  activeChannel
                    ? `导入本地音频替换「${activeChannel.name}」音色（也可直接从音效库或文件夹拖入）`
                    : '导入本地音频新建自定义音色合成器（.wav / .ogg / .mp3）'
                }
              >
                <Upload size={13} />
                <span>{importingCustomTimbre ? '识别中…' : '导入音频'}</span>
              </button>
            </>
          )}
          {showDownloadBtn && activeBuiltinTimbre && activeTimbreState && (
            <button
              type="button"
              className={`editor-midi-btn is-download ${activeTimbreState.downloading ? 'is-busy' : ''}`}
              disabled={activeTimbreState.downloading}
              onClick={() => onDownloadTimbre?.(activeBuiltinTimbre)}
              title={
                activeTimbreState.dirPath
                  ? `下载 ${activeTimbreInfo.name} 到 ${activeTimbreState.dirPath}`
                  : `下载 ${activeTimbreInfo.name} 音色包 (${activeTimbreInfo.approxSizeMb.toFixed(1)} MB)`
              }
            >
              <Download size={13} />
              <span>
                {activeTimbreState.downloading
                  ? `下载中 ${Math.round((activeTimbreState.progress ?? 0) * 100)}%`
                  : `下载音色 ${activeTimbreInfo.approxSizeMb.toFixed(1)}MB`}
              </span>
            </button>
          )}
          {showDeleteBtn && activeBuiltinTimbre && activeTimbreState && (
            <button
              type="button"
              className="editor-midi-btn is-icon is-danger-ghost"
              onClick={() => onDeleteTimbre?.(activeBuiltinTimbre)}
              title={
                activeTimbreState.dirPath
                  ? `删除本地音色 (${activeTimbreState.dirPath})`
                  : `删除已下载的 ${activeTimbreInfo.name} 音色缓存`
              }
              aria-label={`删除 ${activeTimbreInfo.name} 音色`}
            >
              <Trash2 size={13} />
            </button>
          )}
          {statusLabel && (
            <span className="editor-midi-status-chip" data-tone={statusTone} title={statusLabel}>
              {statusLabel}
            </span>
          )}
        </div>

        <div className="editor-midi-toolbar-group">
          <button
            type="button"
            className="editor-midi-btn is-icon"
            onClick={onClose}
            aria-label="退出 MIDI 钢琴卷帘"
            title="退出 MIDI 钢琴卷帘"
          >
            <X size={14} />
          </button>
        </div>
      </div>

      <div className="editor-midi-body-row">
        <aside className="editor-midi-synth-rail" aria-label="合成器列表">
          <div className="editor-midi-synth-list">
            {channels.map((ch) => {
              const info = getMidiTimbreCatalogItem(ch.timbre);
              const timbreLabel = getMidiTimbreDisplayName(ch.timbre, ch.customSample);
              const badgeLabel =
                ch.timbre === 'custom' && ch.customSample
                  ? `自·${midiNoteName(ch.customSample.rootNote)}`
                  : info.shortLabel;
              const isActive = activeChannel?.id === ch.id;
              const isEditing = editingChannelId === ch.id;
              const isDropReplace = typeof dropTarget === 'object' && dropTarget.replaceId === ch.id;
              return (
                <div
                  key={ch.id}
                  role="button"
                  tabIndex={0}
                  className={`editor-midi-synth-card ${isActive ? 'is-active' : ''} ${ch.enabled ? '' : 'is-disabled'} ${isDropReplace ? 'is-drop-target' : ''}`}
                  title={`${ch.name} (${timbreLabel}) · 拖入音效可替换音色 · 双击改名 / 右键或点 × 删除`}
                  onDragOver={(e) => {
                    if (!isCustomSoundDrag(e)) return;
                    e.preventDefault();
                    e.stopPropagation();
                    e.dataTransfer.dropEffect = 'copy';
                    if (typeof dropTarget !== 'object' || dropTarget.replaceId !== ch.id) {
                      setDropTarget({ replaceId: ch.id, name: ch.name });
                    }
                  }}
                  onDrop={(e) => {
                    setDropTarget('none');
                    if (!isCustomSoundDrag(e)) return;
                    const payload = extractCustomImportPayload(e);
                    if (!payload) return;
                    e.preventDefault();
                    e.stopPropagation();
                    if (!importingCustomTimbre) void onImportCustomTimbre?.({ mode: 'replace', channelId: ch.id }, payload);
                  }}
                  onClick={() => {
                    if (editingChannelId === ch.id) return;
                    onTrackChange((prev) => selectSynthChannel(prev, ch.id));
                    setSelectedIds(new Set());
                  }}
                  onDoubleClick={(e) => {
                    e.stopPropagation();
                    setEditingChannelId(ch.id);
                    setEditingName(ch.name);
                  }}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    void confirmChannelDeletion(ch, () => latestPropsRef.current.track, onTrackChange, () => setSelectedIds(new Set()));
                  }}
                  onKeyDown={(e) => {
                    if (isEditing) return;
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      onTrackChange((prev) => selectSynthChannel(prev, ch.id));
                      setSelectedIds(new Set());
                    }
                  }}
                >
                  <button
                    type="button"
                    className="editor-midi-synth-del"
                    aria-label={`删除合成器 ${ch.name}`}
                    title="删除合成器"
                    onClick={(e) => {
                      e.stopPropagation();
                      void confirmChannelDeletion(ch, () => latestPropsRef.current.track, onTrackChange, () => setSelectedIds(new Set()));
                    }}
                  >
                    <X size={10} />
                  </button>
                  <span className="editor-midi-synth-badge">{badgeLabel}</span>
                  {isDropReplace && <span className="editor-midi-synth-drop-pill">替换</span>}
                  {isEditing ? (
                    <input
                      type="text"
                      className="editor-midi-synth-rename"
                      value={editingName}
                      maxLength={24}
                      autoFocus
                      aria-label="重命名合成器"
                      onClick={(e) => e.stopPropagation()}
                      onChange={(e) => setEditingName(e.target.value)}
                      onBlur={() => {
                        onTrackChange((prev) => renameSynthChannel(prev, ch.id, editingName));
                        setEditingChannelId(null);
                      }}
                      onKeyDown={(e) => {
                        e.stopPropagation();
                        if (e.key === 'Enter') {
                          if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                          onTrackChange((prev) => renameSynthChannel(prev, ch.id, editingName));
                          setEditingChannelId(null);
                        } else if (e.key === 'Escape') {
                          setEditingChannelId(null);
                        }
                      }}
                    />
                  ) : (
                    <span className="editor-midi-synth-name">{ch.name}</span>
                  )}
                  <button
                    type="button"
                    className={`editor-midi-synth-dot ${ch.enabled ? 'is-on' : 'is-off'}`}
                    aria-label={ch.enabled ? `关闭合成器 ${ch.name}` : `开启合成器 ${ch.name}`}
                    aria-pressed={ch.enabled}
                    title={ch.enabled ? '已开启（点击静音并跳过导出）' : '已关闭（点击开启）'}
                    onClick={(e) => {
                      e.stopPropagation();
                      onTrackChange((prev) => toggleSynthChannelEnabled(prev, ch.id));
                    }}
                  />
                </div>
              );
            })}
            <button
              type="button"
              className="editor-midi-synth-add"
              aria-label="新增合成器"
              title="添加新的合成器（也可直接把音效拖到这里新建自定义音色）"
              onClick={() => {
                const nextBuiltin = isBuiltinMidiTimbre(activeTimbre) ? activeTimbre : 'piano';
                onTrackChange((prev) => addSynthChannel(prev, nextBuiltin));
                setSelectedIds(new Set());
              }}
            >
              <Plus size={18} />
            </button>
          </div>
        </aside>

        <div className="editor-midi-workspace">
          <div
            ref={rollAreaRef}
            className="editor-midi-roll-area"
            data-wheel-scroll="true"
          >
            <canvas
              ref={keysCanvasRef}
              className="editor-midi-keys-canvas"
              onPointerDown={handleKeyPointerDown}
              onPointerMove={handleKeyPointerMove}
              onPointerUp={handleKeyPointerUp}
              onPointerCancel={handleKeyPointerUp}
              onPointerLeave={() => {
                handleKeyPointerUp();
                setHoverInfo(null);
              }}
            />

            <div className="editor-midi-grid-wrap">
              <canvas
                ref={gridCanvasRef}
                className="editor-midi-grid-canvas"
                style={{ cursor: activeChannel ? cursorStyle : 'default' }}
                onContextMenu={(e) => e.preventDefault()}
                onPointerDown={handleGridPointerDown}
                onPointerMove={handleGridPointerMove}
                onPointerUp={(e) => finishGridPointer(true, e)}
                onPointerCancel={() => finishGridPointer(false)}
                onPointerLeave={() => {
                  lastGridPointerClientRef.current = null;
                  const drag = rollDragRef.current;
                  if (drag?.kind !== 'move' && drag?.kind !== 'resize') {
                    objectSnapPreviewTimeRef.current = null;
                  }
                  setHoverInfo(null);
                  setCursorStyle('default');
                  scheduleDraw();
                }}
              />
              {!activeChannel && (
                <div className="editor-midi-empty-synths">
                  <p>当前未启用任何合成器，导出 .osz 将保持谱面默认音效设置</p>
                  <button
                    type="button"
                    className="editor-midi-btn is-active"
                    onClick={() => onTrackChange((prev) => addSynthChannel(prev, 'piano'))}
                  >
                    <Plus size={14} />
                    <span>新建合成器</span>
                  </button>
                </div>
              )}
              {(hoverInfo || selectedIds.size > 1) && (
                <div className="editor-midi-pitch-badge">
                  {hoverInfo
                    ? hoverInfo.part === 'resize' && typeof hoverInfo.noteLengthMs === 'number'
                      ? `${midiNoteName(hoverInfo.pitch)} · ${Math.round(hoverInfo.noteLengthMs)}ms${
                          hoverInfo.selectedCount && hoverInfo.selectedCount > 1
                            ? ` (×${hoverInfo.selectedCount})`
                            : ''
                        }`
                      : hoverInfo.selectedCount && hoverInfo.selectedCount > 1
                        ? `${midiNoteName(hoverInfo.pitch)} · 已选 ${hoverInfo.selectedCount}`
                        : midiNoteName(hoverInfo.pitch)
                    : `已选 ${selectedIds.size}`}
                </div>
              )}
            </div>
          </div>

          {track.laneVisible && (
            <div className="editor-midi-lane" style={{ height: track.laneHeight }}>
              <div
                className="editor-midi-lane-resizer"
                onPointerDown={handleLaneResizerDown}
                title="上下拖动调整力度面板高度"
              />
              <div className="editor-midi-lane-body">
                <div className="editor-midi-lane-sidebar">
                  <span className="editor-midi-lane-title">力度</span>
                  <button
                    type="button"
                    className="editor-midi-lane-hide"
                    onClick={() => onTrackChange((prev) => ({ ...prev, laneVisible: false }))}
                    title="隐藏力度条"
                    aria-label="隐藏力度条"
                  >
                    <X size={12} />
                  </button>
                </div>
                <div className="editor-midi-lane-canvas-wrap">
                  <canvas
                    ref={laneCanvasRef}
                    className="editor-midi-lane-canvas"
                    onPointerDown={handleLanePointerDown}
                    onPointerMove={handleLanePointerMove}
                    onPointerUp={handleLanePointerUp}
                    onPointerCancel={handleLanePointerCancel}
                  />
                  {laneReadout && (
                    <div
                      className="editor-midi-lane-readout"
                      style={{ left: laneReadout.x, top: Math.max(22, laneReadout.y) }}
                      data-testid="midi-lane-readout"
                    >
                      {laneReadout.count > 1 ? `${laneReadout.pct}% · 已选 ${laneReadout.count}` : `${laneReadout.pct}%`}
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}
        </div>
      </div>

      {dropTarget === 'add' && (
        <div className="editor-midi-drop-overlay" data-testid="midi-custom-drop-overlay">
          <div className="editor-midi-drop-card">
            <Music2 size={22} className="editor-midi-drop-icon" />
            <div className="editor-midi-drop-title">松开新建自定义音色合成器</div>
            <div className="editor-midi-drop-sub">
              自动识别基准音高（支持移调与混音）；拖到左侧已有合成器卡片可替换其音色
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

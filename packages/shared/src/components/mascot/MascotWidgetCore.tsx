import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import {
  CircleHelp,
  Compass,
  EyeOff,
  FolderOpen,
  PanelTopOpen,
  RefreshCw,
  Settings2,
  SlidersHorizontal,
  Sparkles,
  Wrench,
  X,
} from 'lucide-react';
import { toast } from 'sonner';
import { formatEditorTimestamp } from '../../lib/formatEditorTimestamp';
import { HsbCheckbox, HsbSlider, SegmentedControl } from '../ui';
import {
  computeDragSwayDeg,
  getMascotQuickActions,
  nextPokeReaction,
  pickDragDropLine,
  type MascotQuickAction,
} from './mascotInteraction';
import {
  pickBeatmapIssueLine,
  pickRandomMascotLine,
  pickSoundBanter,
  pickVisitGreeting,
  type MascotFrame,
  type MascotLineResult,
} from './mascotLines';
import {
  MASCOT_SETTINGS_PANEL_SIZE,
  clampMascotPosition,
  clampMenuPosition,
  clearSavedMascotPosition,
  computeBubblePlacement,
  computeSettingsPanelPlacement,
  defaultMascotPosition,
  loadSavedMascotPosition,
  saveMascotPosition,
  type MascotPoint,
  type MascotSize,
} from './mascotPosition';
import {
  chatterConfig,
  clampMascotScale,
  loadMascotCollapsed,
  loadMascotSettings,
  MASCOT_NARROW_VIEWPORT_MAX_WIDTH,
  resolveEffectiveScale,
  resolveSpriteSize,
  saveMascotCollapsed,
  saveMascotSettings,
  useMascotSettings,
  type MascotChatterLevel,
  type MascotSettings,
} from './mascotSettings';
import { MascotSpriteCore } from './MascotSpriteCore';
import type {
  MascotDesktopQuickActionKind,
  MascotEditorBridgeAdapter,
  MascotMood,
  MascotViewName,
} from './mascotTypes';
import './MascotWidget.css';

interface LightBubbleState {
  id: number;
  text: string;
  mood: MascotMood;
  sweat?: boolean;
  issueBeatmapKey?: string;
  issueTimeMs?: number;
  issueObjectId?: string;
  showMapsetToolsCta?: boolean;
}

export interface MascotWidgetCoreProps {
  platform: 'web' | 'desktop';
  view: MascotViewName;
  userId: number | null;
  username: string | null;
  previousSeenAt: string | null;
  meChecked: boolean;
  assets: Record<MascotFrame, string>;
  editorBridge: MascotEditorBridgeAdapter;
  onNavigateLink: (href: string) => void;
  onOpenPageHelp: () => void;
  isEditorPlaying: boolean;
  hasSongsFolder?: boolean;
  onRunDesktopQuickAction?: (kind: MascotDesktopQuickActionKind) => Promise<void> | void;
}

const LOCAL_VISIT_STORAGE_KEY = 'hsb.mascot.lastVisitMs.v1';
const MODAL_SELECTOR =
  '.hsb-confirm-dialog, [data-hsb-select-content], [data-slot="dialog-content"], [data-slot="alert-dialog-content"], [data-editor-modal="true"]';

function readViewport(): MascotSize {
  if (typeof window === 'undefined') return { width: 1280, height: 720 };
  return { width: window.innerWidth, height: window.innerHeight };
}

function readLocalVisitMs(): number | null {
  try {
    if (typeof window === 'undefined') return null;
    const raw = window.localStorage.getItem(LOCAL_VISIT_STORAGE_KEY);
    if (!raw) return null;
    const n = Number(raw);
    return Number.isFinite(n) && n > 0 ? n : null;
  } catch {
    return null;
  }
}

function writeLocalVisitMs(nowMs: number): void {
  try {
    if (typeof window === 'undefined') return;
    window.localStorage.setItem(LOCAL_VISIT_STORAGE_KEY, String(Math.round(nowMs)));
  } catch {
    return;
  }
}

function renderActionIcon(action: MascotQuickAction) {
  if (action.kind === 'open-mapset-tools') return <Wrench size={14} />;
  if (action.kind === 'open-help') return <CircleHelp size={14} />;
  if (action.kind === 'navigate') return <Compass size={14} />;
  if (action.desktopAction === 'check-update') return <RefreshCw size={14} />;
  if (action.desktopAction === 'open-settings') return <Settings2 size={14} />;
  return <FolderOpen size={14} />;
}

export function MascotWidgetCore({
  platform,
  view,
  userId,
  username,
  previousSeenAt,
  meChecked,
  assets,
  editorBridge,
  onNavigateLink,
  onOpenPageHelp,
  isEditorPlaying,
  hasSongsFolder = false,
  onRunDesktopQuickAction,
}: MascotWidgetCoreProps) {
  const settings = useMascotSettings();
  const [viewport, setViewport] = useState<MascotSize>(() => readViewport());
  const [collapsed, setCollapsed] = useState<boolean>(() => loadMascotCollapsed());
  const [dragging, setDragging] = useState(false);
  const [hovered, setHovered] = useState(false);
  const [dodging, setDodging] = useState(false);
  const [blinking, setBlinking] = useState(false);
  const [liftedGlance, setLiftedGlance] = useState(false);
  const [speaking, setSpeaking] = useState(false);
  const [holdExpression, setHoldExpression] = useState(false);
  const [mood, setMood] = useState<MascotMood>('normal');
  const [showSweat, setShowSweat] = useState(false);
  const [bubble, setBubble] = useState<LightBubbleState | null>(null);
  const [menuPos, setMenuPos] = useState<MascotPoint | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [modalOpen, setModalOpen] = useState(false);
  const [ackIssueSig, setAckIssueSig] = useState<string>('');
  const [editorState, setEditorState] = useState(() => editorBridge.readLiveState());

  const isCompactWorkspace = viewport.width <= 1120 || view === 'editor';
  const effectiveScale = resolveEffectiveScale(settings, isCompactWorkspace);
  const spriteSize = useMemo(() => resolveSpriteSize(effectiveScale), [effectiveScale]);

  const [rawPos, setPos] = useState<MascotPoint>(() => {
    const vp = readViewport();
    const s = resolveSpriteSize(resolveEffectiveScale(loadMascotSettings(), vp.width <= 1120 || view === 'editor'));
    return loadSavedMascotPosition(vp, s) ?? defaultMascotPosition(vp, s);
  });
  const pos = useMemo(() => clampMascotPosition(rawPos, viewport, spriteSize), [rawPos, viewport, spriteSize]);

  const stageRef = useRef<HTMLDivElement | null>(null);
  const bubbleRef = useRef<HTMLDivElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const settingsRef = useRef<HTMLDivElement | null>(null);

  const bubbleSeqRef = useRef(0);
  const showLineRef = useRef<
    (
      line: MascotLineResult,
      opts?: {
        durationMs?: number;
        followUp?: MascotLineResult;
        issueBeatmapKey?: string;
        issueTimeMs?: number;
        issueObjectId?: string;
        showMapsetToolsCta?: boolean;
      },
    ) => void
  >(() => {});
  const hideTimerRef = useRef<number | null>(null);
  const speakTimerRef = useRef<number | null>(null);
  const holdTimerRef = useRef<number | null>(null);
  const followUpTimerRef = useRef<number | null>(null);
  const dodgeTimerRef = useRef<number | null>(null);
  const lastLineRef = useRef<string | null>(null);
  const greetedRef = useRef(false);
  const pokeTimestampsRef = useRef<number[]>([]);
  const lastSoundBanterAtRef = useRef(0);
  const lastIssueAlertAtRef = useRef(0);
  const seenIssueSigsRef = useRef<Set<string>>(new Set());
  const dragStateRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    origX: number;
    origY: number;
    lastX: number;
    lastT: number;
    sway: number;
    moved: boolean;
  } | null>(null);
  const suppressClickRef = useRef(false);
  const isQuietMode = view === 'editor' && (isEditorPlaying || modalOpen);

  const clearTimers = useCallback(() => {
    if (hideTimerRef.current !== null) window.clearTimeout(hideTimerRef.current);
    if (speakTimerRef.current !== null) window.clearTimeout(speakTimerRef.current);
    if (holdTimerRef.current !== null) window.clearTimeout(holdTimerRef.current);
    if (followUpTimerRef.current !== null) window.clearTimeout(followUpTimerRef.current);
    hideTimerRef.current = null;
    speakTimerRef.current = null;
    holdTimerRef.current = null;
    followUpTimerRef.current = null;
  }, []);

  const dismissBubble = useCallback(() => {
    clearTimers();
    setBubble(null);
    setSpeaking(false);
    setHoldExpression(false);
    setShowSweat(false);
  }, [clearTimers]);

  const showLine = useCallback(
    (
      line: MascotLineResult,
      opts?: {
        durationMs?: number;
        followUp?: MascotLineResult;
        issueBeatmapKey?: string;
        issueTimeMs?: number;
        issueObjectId?: string;
        showMapsetToolsCta?: boolean;
      },
    ) => {
      clearTimers();
      const id = ++bubbleSeqRef.current;
      const durationMs = opts?.durationMs ?? Math.min(9000, Math.max(3800, line.text.length * 140));
      setMood(line.mood);
      setShowSweat(Boolean(line.sweat));
      setSpeaking(true);
      setHoldExpression(true);
      setBubble({
        id,
        text: line.text,
        mood: line.mood,
        sweat: line.sweat,
        issueBeatmapKey: opts?.issueBeatmapKey,
        issueTimeMs: opts?.issueTimeMs,
        issueObjectId: opts?.issueObjectId,
        showMapsetToolsCta: opts?.showMapsetToolsCta,
      });
      lastLineRef.current = line.text;

      speakTimerRef.current = window.setTimeout(() => {
        setSpeaking(false);
      }, Math.min(2400, Math.max(900, line.text.length * 55)));

      if (opts?.followUp) {
        const nextLine = opts.followUp;
        followUpTimerRef.current = window.setTimeout(() => {
          showLineRef.current(nextLine, { durationMs: 5200 });
        }, Math.max(2400, line.text.length * 105));
        return;
      }

      holdTimerRef.current = window.setTimeout(() => {
        setHoldExpression(false);
        setShowSweat(false);
      }, durationMs);

      hideTimerRef.current = window.setTimeout(() => {
        setBubble((cur) => (cur?.id === id ? null : cur));
      }, durationMs);
    },
    [clearTimers],
  );
  useEffect(() => {
    showLineRef.current = showLine;
  }, [showLine]);

  const updateSettings = useCallback((patch: Partial<MascotSettings>) => {
    saveMascotSettings({ ...settings, ...patch });
  }, [settings]);

  const setCollapsedState = useCallback((next: boolean) => {
    setCollapsed(next);
    saveMascotCollapsed(next);
    if (next) {
      setBlinking(false);
      setMenuPos(null);
      setSettingsOpen(false);
      dismissBubble();
    }
  }, [dismissBubble]);

  useEffect(() => {
    const onResize = () => {
      const vp = readViewport();
      setViewport(vp);
      if (vp.width <= MASCOT_NARROW_VIEWPORT_MAX_WIDTH) {
        setCollapsedState(true);
      }
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [setCollapsedState]);

  useEffect(() => {
    if (!settings.enabled || collapsed) return;
    let disposed = false;
    let timer = 0;
    let blinkEndTimer = 0;
    const schedule = () => {
      const delay = 2800 + Math.random() * 4400;
      timer = window.setTimeout(() => {
        if (disposed) return;
        setBlinking(true);
        blinkEndTimer = window.setTimeout(() => {
          if (!disposed) setBlinking(false);
          schedule();
        }, 145);
      }, delay);
    };
    schedule();
    return () => {
      disposed = true;
      window.clearTimeout(timer);
      window.clearTimeout(blinkEndTimer);
    };
  }, [settings.enabled, collapsed]);

  useEffect(() => {
    if (!dragging) return;
    const timer = window.setTimeout(() => setLiftedGlance(true), 600);
    return () => window.clearTimeout(timer);
  }, [dragging]);

  useEffect(() => {
    let queued = false;
    let stopped = false;
    const checkModal = () => {
      if (queued || stopped) return;
      queued = true;
      queueMicrotask(() => {
        queued = false;
        if (!stopped) setModalOpen(settings.enabled && Boolean(document.querySelector(MODAL_SELECTOR)));
      });
    };
    checkModal();
    const observer = settings.enabled ? new MutationObserver(checkModal) : null;
    observer?.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-editor-modal', 'data-slot'] });
    return () => {
      stopped = true;
      observer?.disconnect();
    };
  }, [settings.enabled]);

  const lastBeatmapKeyRef = useRef(editorState.beatmapKey);
  useEffect(() => {
    const unsubscribeState = editorBridge.subscribeState((next) => {
      if (next.beatmapKey !== lastBeatmapKeyRef.current) {
        lastBeatmapKeyRef.current = next.beatmapKey;
        seenIssueSigsRef.current.clear();
        setAckIssueSig('');
        setBubble((cur) => (cur?.issueBeatmapKey && cur.issueBeatmapKey !== next.beatmapKey ? null : cur));
      } else if (next.issues.length === 0) {
        seenIssueSigsRef.current.clear();
        setAckIssueSig('');
      }
      setEditorState(next);
    });
    const unsubscribeSound = editorBridge.subscribeSoundEvent((event) => {
      if (!settings.enabled || !settings.soundBanter || collapsed || isQuietMode) return;
      const cfg = chatterConfig(settings.chatterLevel);
      const now = Date.now();
      if (now - lastSoundBanterAtRef.current < cfg.soundCooldownMs) return;
      if (Math.random() > cfg.soundChance) return;
      lastSoundBanterAtRef.current = now;
      showLine(pickSoundBanter(event));
    });
    return () => {
      unsubscribeState();
      unsubscribeSound();
    };
  }, [collapsed, editorBridge, isQuietMode, settings.chatterLevel, settings.enabled, settings.soundBanter, showLine]);

  const currentIssueKey = useMemo(
    () => `${editorState.beatmapKey}::${editorState.issues.map((i) => i.signature).join('|')}`,
    [editorState.beatmapKey, editorState.issues],
  );

  const quietIssueCount =
    settings.enabled &&
    settings.editorChecks &&
    view === 'editor' &&
    editorState.active &&
    editorState.issues.length > 0 &&
    !collapsed &&
    isQuietMode &&
    ackIssueSig !== currentIssueKey
      ? editorState.issues.length
      : 0;

  useEffect(() => {
    if (!settings.enabled || !settings.editorChecks || view !== 'editor' || !editorState.active) {
      return;
    }
    if (editorState.issues.length === 0) {
      seenIssueSigsRef.current.clear();
      return;
    }
    if (collapsed || isQuietMode) return;
    const unseen = editorState.issues.filter((i) => !seenIssueSigsRef.current.has(i.signature));
    if (unseen.length === 0) return;
    const cfg = chatterConfig(settings.chatterLevel);
    const now = Date.now();
    if (now - lastIssueAlertAtRef.current < cfg.issueCooldownMs) return;
    lastIssueAlertAtRef.current = now;
    const first = unseen[0];
    const targetBeatmapKey = editorState.beatmapKey;
    seenIssueSigsRef.current.add(first.signature);
    const timer = window.setTimeout(() => {
      showLine(pickBeatmapIssueLine(first), {
        durationMs: 7600,
        issueBeatmapKey: targetBeatmapKey,
        issueTimeMs: first.firstTimeMs,
        issueObjectId: first.firstObjectId,
        showMapsetToolsCta:
          first.kind === 'overlapping-green-lines' || first.kind === 'unsnapped-objects',
      });
    }, 0);
    return () => window.clearTimeout(timer);
  }, [
    collapsed,
    editorState.active,
    editorState.beatmapKey,
    editorState.issues,
    isQuietMode,
    settings.chatterLevel,
    settings.editorChecks,
    settings.enabled,
    showLine,
    view,
  ]);

  useEffect(() => {
    if (!meChecked || !settings.enabled || !settings.greetOnVisit || collapsed || greetedRef.current) return;
    greetedRef.current = true;
    const nowMs = Date.now();
    const lastLocalVisitMs = readLocalVisitMs();
    const greeting = pickVisitGreeting({
      username,
      previousSeenAt,
      lastLocalVisitMs,
      nowMs,
      isGuest: userId === null,
      platform,
    });
    writeLocalVisitMs(nowMs);
    if (greeting && !isQuietMode) {
      const timer = window.setTimeout(() => showLine(greeting, { durationMs: 6500 }), 700);
      return () => window.clearTimeout(timer);
    }
  }, [collapsed, isQuietMode, meChecked, platform, previousSeenAt, settings.enabled, settings.greetOnVisit, showLine, userId, username]);

  useEffect(() => {
    if (!menuPos && !settingsOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (target && (menuRef.current?.contains(target) || settingsRef.current?.contains(target) || stageRef.current?.contains(target))) {
        return;
      }
      setMenuPos(null);
      setSettingsOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setMenuPos(null);
        setSettingsOpen(false);
      }
    };
    window.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [menuPos, settingsOpen]);

  useEffect(() => () => {
    clearTimers();
    if (dodgeTimerRef.current !== null) window.clearTimeout(dodgeTimerRef.current);
  }, [clearTimers]);

  const handleOpenMenu = useCallback(
    (clientX: number, clientY: number) => {
      setSettingsOpen(false);
      setMenuPos(clampMenuPosition({ x: clientX, y: clientY }, { width: 210, height: 280 }, viewport));
    },
    [viewport],
  );

  const handleContextMenu = useCallback(
    (e: ReactMouseEvent) => {
      e.preventDefault();
      e.stopPropagation();
      handleOpenMenu(e.clientX, e.clientY);
    },
    [handleOpenMenu],
  );

  const handlePointerDown = useCallback(
    (e: ReactPointerEvent<HTMLButtonElement>) => {
      if (e.button !== 0) return;
      e.currentTarget.setPointerCapture(e.pointerId);
      dragStateRef.current = {
        pointerId: e.pointerId,
        startX: e.clientX,
        startY: e.clientY,
        origX: pos.x,
        origY: pos.y,
        lastX: e.clientX,
        lastT: performance.now(),
        sway: 0,
        moved: false,
      };
    },
    [pos.x, pos.y],
  );

  const handlePointerMove = useCallback(
    (e: ReactPointerEvent<HTMLButtonElement>) => {
      const ds = dragStateRef.current;
      if (!ds || ds.pointerId !== e.pointerId) return;
      const dx = e.clientX - ds.startX;
      const dy = e.clientY - ds.startY;
      if (!ds.moved && Math.hypot(dx, dy) > 5) {
        ds.moved = true;
        setDragging(true);
        setMenuPos(null);
      }
      if (!ds.moved) return;
      const now = performance.now();
      const sway = computeDragSwayDeg(e.clientX - ds.lastX, now - ds.lastT, ds.sway);
      ds.lastX = e.clientX;
      ds.lastT = now;
      ds.sway = sway;
      if (stageRef.current) {
        stageRef.current.style.setProperty('--mascot-drag-tilt', `${sway}deg`);
      }
      setPos(clampMascotPosition({ x: ds.origX + dx, y: ds.origY + dy }, viewport, spriteSize));
    },
    [spriteSize, viewport],
  );

  const handlePointerUp = useCallback(
    (e: ReactPointerEvent<HTMLButtonElement>) => {
      const ds = dragStateRef.current;
      if (!ds || ds.pointerId !== e.pointerId) return;
      dragStateRef.current = null;
      if (stageRef.current) {
        stageRef.current.style.removeProperty('--mascot-drag-tilt');
      }
      if (ds.moved) {
        suppressClickRef.current = true;
        setDragging(false);
        setLiftedGlance(false);
        const finalPos = clampMascotPosition(
          { x: ds.origX + (e.clientX - ds.startX), y: ds.origY + (e.clientY - ds.startY) },
          viewport,
          spriteSize,
        );
        setPos(finalPos);
        saveMascotPosition(finalPos);
        const dropLine = pickDragDropLine();
        if (dropLine && !isQuietMode) showLine(dropLine, { durationMs: 3200 });
      }
    },
    [isQuietMode, showLine, spriteSize, viewport],
  );

  const handlePointerCancel = useCallback((e: ReactPointerEvent<HTMLButtonElement>) => {
    const ds = dragStateRef.current;
    if (!ds || ds.pointerId !== e.pointerId) return;
    dragStateRef.current = null;
    if (stageRef.current) {
      stageRef.current.style.removeProperty('--mascot-drag-tilt');
    }
    setDragging(false);
    setLiftedGlance(false);
  }, []);

  const handleActorClick = useCallback(() => {
    if (suppressClickRef.current) {
      suppressClickRef.current = false;
      return;
    }
    setMenuPos(null);
    const poke = nextPokeReaction(pokeTimestampsRef.current);
    pokeTimestampsRef.current = poke.timestamps;
    if (poke.tier === 'dodge') {
      setDodging(true);
      if (dodgeTimerRef.current !== null) window.clearTimeout(dodgeTimerRef.current);
      dodgeTimerRef.current = window.setTimeout(() => setDodging(false), 380);
    }
    if (poke.line) {
      showLine(poke.line, { durationMs: 4200 });
      return;
    }
    const picked = pickRandomMascotLine(view, lastLineRef.current);
    showLine(picked, { followUp: picked.followUp });
  }, [showLine, view]);

  const handleQuickAction = useCallback(
    async (action: MascotQuickAction) => {
      setMenuPos(null);
      if (action.kind === 'open-mapset-tools') {
        if (!editorBridge.openMapsetTools?.()) {
          toast.info('请在编辑器中打开「图集工具与自检」。');
        }
        return;
      }
      if (action.kind === 'open-help') {
        onOpenPageHelp();
        return;
      }
      if (action.kind === 'navigate' && action.href) {
        onNavigateLink(action.href);
        return;
      }
      if (action.kind === 'desktop-action' && action.desktopAction && onRunDesktopQuickAction) {
        await onRunDesktopQuickAction(action.desktopAction);
      }
    },
    [editorBridge, onNavigateLink, onOpenPageHelp, onRunDesktopQuickAction],
  );

  const handleBadgeClick = useCallback(
    (e: ReactMouseEvent) => {
      e.stopPropagation();
      const first = editorState.issues[0];
      if (!first) return;
      setAckIssueSig(currentIssueKey);
      showLine(pickBeatmapIssueLine(first), {
        durationMs: 8000,
        issueBeatmapKey: editorState.beatmapKey,
        issueTimeMs: first.firstTimeMs,
        issueObjectId: first.firstObjectId,
        showMapsetToolsCta:
          first.kind === 'overlapping-green-lines' || first.kind === 'unsnapped-objects',
      });
    },
    [currentIssueKey, editorState.beatmapKey, editorState.issues, showLine],
  );

  const quickActions = useMemo(
    () => getMascotQuickActions(view, platform, { hasSongsFolder }),
    [hasSongsFolder, platform, view],
  );

  const showQuickOnRight = pos.x < 68;
  const bubblePlacement = useMemo(
    () => computeBubblePlacement(pos, spriteSize, viewport, 276),
    [pos, spriteSize, viewport],
  );
  const settingsPlacement = useMemo(
    () => computeSettingsPanelPlacement(pos, spriteSize, viewport, MASCOT_SETTINGS_PANEL_SIZE),
    [pos, spriteSize, viewport],
  );

  if (!settings.enabled) return null;

  if (collapsed) {
    return (
      <button
        type="button"
        className="hsb-mascot-collapsed-pill"
        data-testid="mascot-collapsed-pill"
        onClick={() => setCollapsedState(false)}
      >
        <PanelTopOpen size={14} />
        <span>十云</span>
        {editorState.active && editorState.issues.length > 0 && settings.editorChecks && (
          <span className="hsb-mascot-pill-count">{editorState.issues.length}</span>
        )}
      </button>
    );
  }

  return (
    <>
      <div
        ref={stageRef}
        className={`hsb-mascot-stage${hovered ? ' is-hovered' : ''}${dragging ? ' is-dragging' : ''}${dodging ? ' is-dodging' : ''}`}
        style={{
          left: pos.x,
          top: pos.y,
          width: spriteSize.width,
          height: spriteSize.height,
        }}
        data-testid="mascot-stage"
        onMouseEnter={() => setHovered(true)}
        onMouseLeave={() => setHovered(false)}
      >
        <MascotSpriteCore
          assets={assets}
          speaking={speaking}
          mood={mood}
          blinking={blinking}
          holdExpression={holdExpression}
          showSweat={showSweat}
          dragging={dragging}
          liftedGlance={liftedGlance}
        />

        <button
          type="button"
          className={`hsb-mascot-actor-hit${dragging ? ' is-dragging' : ''}`}
          aria-label="看板娘 十云"
          data-testid="mascot-actor"
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerCancel}
          onClick={handleActorClick}
          onContextMenu={handleContextMenu}
        />

        <button
          type="button"
          className={`hsb-mascot-quick-menu${showQuickOnRight ? ' is-right' : ''}${hovered || menuPos ? ' is-visible' : ''}${menuPos ? ' is-active' : ''}`}
          aria-label="十云快捷菜单"
          title="快捷菜单"
          data-testid="mascot-quick-menu"
          onClick={(e) => {
            e.stopPropagation();
            const rect = e.currentTarget.getBoundingClientRect();
            handleOpenMenu(rect.left, rect.bottom + 6);
          }}
        >
          <Sparkles size={14} />
        </button>

        <button
          type="button"
          className={`hsb-mascot-quick-collapse${showQuickOnRight ? ' is-right' : ''}${hovered ? ' is-visible' : ''}`}
          aria-label="收起十云"
          title="收起十云"
          data-testid="mascot-quick-collapse"
          onClick={(e) => {
            e.stopPropagation();
            setCollapsedState(true);
          }}
        >
          <X size={14} />
        </button>

        {quietIssueCount > 0 && settings.editorChecks && (
          <button
            type="button"
            className="hsb-mascot-quiet-badge"
            data-testid="mascot-quiet-badge"
            title={`发现 ${quietIssueCount} 处谱面问题，点击查看`}
            onClick={handleBadgeClick}
          >
            {quietIssueCount}
          </button>
        )}
      </div>

      {bubble && (!bubble.issueBeatmapKey || bubble.issueBeatmapKey === editorState.beatmapKey) && (
        <div
          ref={bubbleRef}
          className="hsb-mascot-bubble"
          data-testid="mascot-bubble"
          style={{
            left: bubblePlacement.left,
            ...(bubblePlacement.place === 'top'
              ? { bottom: bubblePlacement.bottom }
              : { top: bubblePlacement.top }),
            width: bubblePlacement.width,
            maxHeight: bubblePlacement.maxHeight,
          }}
        >
          <div>{bubble.text}</div>
          {(bubble.issueTimeMs !== undefined || bubble.showMapsetToolsCta) && (
            <div className="hsb-mascot-bubble-actions">
              {bubble.issueTimeMs !== undefined && (
                <button
                  type="button"
                  className="hsb-mascot-bubble-cta"
                  onClick={() => {
                    if (!bubble.issueBeatmapKey || bubble.issueBeatmapKey === editorState.beatmapKey) {
                      editorBridge.jumpToIssue(bubble.issueTimeMs!, bubble.issueObjectId);
                    }
                    dismissBubble();
                  }}
                >
                  跳到 {formatEditorTimestamp(bubble.issueTimeMs)}
                </button>
              )}
              {bubble.showMapsetToolsCta && editorBridge.openMapsetTools && (
                <button
                  type="button"
                  className="hsb-mascot-bubble-cta"
                  onClick={() => {
                    editorBridge.openMapsetTools?.();
                    dismissBubble();
                  }}
                >
                  打开图集工具与自检
                </button>
              )}
              <button
                type="button"
                className="hsb-mascot-bubble-cta is-ghost"
                onClick={dismissBubble}
              >
                知道了
              </button>
            </div>
          )}
        </div>
      )}

      {menuPos && (
        <div
          ref={menuRef}
          className="hsb-mascot-menu"
          data-testid="mascot-menu"
          style={{ left: menuPos.x, top: menuPos.y }}
          role="menu"
        >
          {quickActions.map((action) => (
            <button
              key={action.id}
              type="button"
              role="menuitem"
              className="hsb-mascot-menu-item"
              onClick={() => void handleQuickAction(action)}
            >
              {renderActionIcon(action)}
              <span>{action.label}</span>
            </button>
          ))}
          <div className="hsb-mascot-menu-sep" />
          <button
            type="button"
            role="menuitem"
            className="hsb-mascot-menu-item"
            onClick={() => {
              setMenuPos(null);
              const picked = pickRandomMascotLine(view, lastLineRef.current);
              showLine(picked, { followUp: picked.followUp });
            }}
          >
            <Sparkles size={14} />
            <span>随便说句</span>
          </button>
          <button
            type="button"
            role="menuitem"
            className="hsb-mascot-menu-item"
            onClick={() => {
              setMenuPos(null);
              setSettingsOpen(true);
            }}
          >
            <SlidersHorizontal size={14} />
            <span>十云设置…</span>
          </button>
          <button
            type="button"
            role="menuitem"
            className="hsb-mascot-menu-item"
            onClick={() => setCollapsedState(true)}
          >
            <X size={14} />
            <span>收起十云</span>
          </button>
          <button
            type="button"
            role="menuitem"
            className="hsb-mascot-menu-item"
            onClick={() => {
              setMenuPos(null);
              updateSettings({ enabled: false });
              toast.info('已隐藏「十云」，可在设置里重新开启。');
            }}
          >
            <EyeOff size={14} />
            <span>隐藏十云</span>
          </button>
        </div>
      )}

      {settingsOpen && (
        <div
          ref={settingsRef}
          className="hsb-mascot-settings"
          data-testid="mascot-settings"
          style={{ left: settingsPlacement.left, top: settingsPlacement.top }}
        >
          <div className="hsb-mascot-settings-head">
            <span>十云设置</span>
            <button
              type="button"
              className="hsb-mascot-icon-btn"
              aria-label="关闭十云设置"
              onClick={() => setSettingsOpen(false)}
            >
              <X size={14} />
            </button>
          </div>

          <div className="hsb-mascot-setting-block">
            <div className="hsb-mascot-setting-row">
              <span>立绘大小</span>
              <span className="hsb-mascot-setting-meta">
                <span>{Math.round(effectiveScale * 100)}%</span>
                {settings.scale !== null && (
                  <button
                    type="button"
                    className="hsb-mascot-mini-btn"
                    onClick={() => updateSettings({ scale: null })}
                  >
                    自动
                  </button>
                )}
              </span>
            </div>
            <HsbSlider
              min={60}
              max={150}
              step={5}
              value={Math.round(effectiveScale * 100)}
              onValueChange={(nextVal) => updateSettings({ scale: clampMascotScale(nextVal / 100) })}
              aria-label="十云立绘缩放比例"
            />
          </div>

          <div className="hsb-mascot-setting-block">
            <label className="hsb-mascot-toggle-row">
              <span>访问与时段问候</span>
              <HsbCheckbox
                checked={settings.greetOnVisit}
                onCheckedChange={(checked) => updateSettings({ greetOnVisit: checked })}
              />
            </label>
            <label className="hsb-mascot-toggle-row">
              <span>编辑器问题提醒</span>
              <HsbCheckbox
                checked={settings.editorChecks}
                onCheckedChange={(checked) => updateSettings({ editorChecks: checked })}
              />
            </label>
            <label className="hsb-mascot-toggle-row">
              <span>试听音效吐槽</span>
              <HsbCheckbox
                checked={settings.soundBanter}
                onCheckedChange={(checked) => updateSettings({ soundBanter: checked })}
              />
            </label>
          </div>

          <div className="hsb-mascot-setting-block">
            <div className="hsb-mascot-setting-row">
              <span>提醒频率</span>
            </div>
            <SegmentedControl<MascotChatterLevel>
              className="hsb-mascot-seg"
              value={settings.chatterLevel}
              onValueChange={(chatterLevel) => updateSettings({ chatterLevel })}
              ariaLabel="提醒频率"
              options={[
                { value: 'quiet', label: '安静' },
                { value: 'normal', label: '适中' },
                { value: 'chatty', label: '话多' },
              ]}
            />
          </div>

          <div className="hsb-mascot-setting-block">
            <div className="hsb-mascot-setting-row">
              <button
                type="button"
                className="hsb-mascot-mini-btn"
                onClick={() => {
                  clearSavedMascotPosition();
                  setPos(defaultMascotPosition(viewport, spriteSize));
                }}
              >
                重置位置
              </button>
              <button
                type="button"
                className="hsb-mascot-mini-btn"
                onClick={() => {
                  setSettingsOpen(false);
                  updateSettings({ enabled: false });
                  toast.info('已隐藏「十云」，可在设置里重新开启。');
                }}
              >
                隐藏十云
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}

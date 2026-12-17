import { HsbSlider } from '@/components/ui';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type FormEvent, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent } from 'react';
import {
  CircleHelp,
  EyeOff,
  MessageSquare,
  MessagesSquare,
  PanelTopOpen,
  Pin,
  PinOff,
  Send,
  SlidersHorizontal,
  Sparkles,
  Square,
  X,
} from 'lucide-react';
import { toast } from 'sonner';
import { formatEditorTimestamp } from '@shared/lib/formatEditorTimestamp';
import { editorInputBlocked } from '@/editor/editorModal';
import { isTypingTarget } from '@/editor/input/shortcutManager';
import type {
  MascotClarificationRequest,
  MascotEditPreview,
  MascotEditProposal,
  MascotEditRollbackToken,
} from '@/editor/beatmap/mascotEditTypes';
import { mascotChatApi, type MascotHistoryMessage, type MascotMood, type MascotPlayableSound } from '@/lib/api';
import { claimAudition, releaseAudition } from '@/lib/audio/auditionGate';
import { getEditorAudioSnapshot, subscribeEditorAudio } from '@/lib/audio/editorAudioBridge';
import {
  applyEditorMascotEdit,
  clearEditorMascotGeometryPreview,
  inspectEditorCurrentSnapForMascot,
  jumpEditorToMascotIssue,
  openEditorAddSampleFromMascot,
  openEditorHelpFromMascot,
  previewEditorMascotEdit,
  readEditorMascotContextKey,
  readEditorMapsetSnapshotForMascot,
  readEditorProjectSaveKey,
  readLiveEditorMascotState,
  rollbackEditorMascotEdit,
  subscribeEditorMascotState,
  subscribeMascotSoundEvent,
  switchEditorToObjectsModeFromMascot,
  triggerEditorSaveFromMascot,
} from '@/lib/mascotEditorBridge';
import { emitDesktopHostMessage } from '@/lib/desktopBridge';
import { loadActiveLocalSkinRef } from '@/lib/desktopLocalSkins';
import { useLocalSoundCache } from '@/lib/localSoundCache';
import { useDesktopStore } from '@/desktop/desktopStore';
import { useStore } from '@/store';
import { MascotChatDrawer } from './MascotChatDrawer';
import { MascotRichCards, MascotRichText } from './MascotRichCards';
import { MascotSprite } from './MascotSprite';
import {
  appendTranscriptEntry,
  clearScopedMascotHistory,
  computeDragSwayDeg,
  getMascotQuickChips,
  isDirectConfirmEditCommand,
  isExplicitSoundSearchMessage,
  loadScopedMascotHistory,
  MAX_MASCOT_HISTORY_ITEMS,
  nextPokeReaction,
  pickDragDropLine,
  saveScopedMascotHistory,
  type MascotBubbleJumpTarget,
  type MascotChatEntry,
  type MascotDesktopQuickActionLike,
  type MascotLocalBeatmapCardLike,
  type MascotLocalSkinCardLike,
  type MascotQuickChip,
} from './mascotInteraction';
import {
  pickBeatmapIssueLine,
  pickRandomMascotLine,
  pickSoundBanter,
  pickVisitGreeting,
  type MascotLineResult,
} from './mascotLines';
import { extractMascotTimestamps } from './mascotLinks';
import { paginateMascotReply } from './mascotPagination';
import {
  MASCOT_DRAWER_SIZE,
  MASCOT_INPUT_BAR_SIZE,
  MASCOT_SETTINGS_PANEL_SIZE,
  clampMascotPosition,
  clampMenuPosition,
  clearSavedMascotPosition,
  computeBubblePlacement,
  computeDrawerPlacement,
  computeInputBarPlacement,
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
  resolveEffectiveScale,
  resolveSpriteSize,
  saveMascotCollapsed,
  saveMascotSettings,
  type MascotChatterLevel,
  type MascotSettings,
} from './mascotSettings';
import {
  applyLocalSkinCard,
  openLocalBeatmapCardInEditor,
  runDesktopQuickAction,
  runDesktopOfflineFallback,
  searchDesktopLocalSounds,
  tryHandleDesktopNativeCommand,
  type MascotLocalBeatmapCard,
  type MascotLocalSkinCard,
} from './mascotDesktopActions';
import './MascotWidget.css';

interface BubbleState {
  id: number;
  text: string;
  pages: string[];
  kind: 'preset' | 'reply' | 'loading' | 'error' | 'proactive';
  sweat?: boolean;
  pinned?: boolean;
  quietNoticeKey?: string;
  jumpTargets?: MascotBubbleJumpTarget[];
  sounds?: MascotPlayableSound[];
  localBeatmaps?: MascotLocalBeatmapCardLike[];
  localSkins?: MascotLocalSkinCardLike[];
  quickActions?: MascotDesktopQuickActionLike[];
  clarification?: MascotClarificationRequest;
  editProposal?: MascotEditProposal;
  editPreview?: MascotEditPreview | null;
  editStatus?: 'pending' | 'applying' | 'applied' | 'rolled_back';
  rollbackToken?: MascotEditRollbackToken;
  editApplySummary?: string;
  editSaved?: boolean;
  appliedProjectKey?: string;
}

interface PendingQuietNotice {
  key: string;
  text: string;
  mood: MascotMood;
  sweat?: boolean;
  jumpTargets?: MascotBubbleJumpTarget[];
  editProposal?: MascotEditProposal;
  editPreview?: MascotEditPreview | null;
}

const LOCAL_VISIT_STORAGE_KEY = 'hsb.mascot.lastVisitMs.v1';
const GREETED_SESSION_PREFIX = 'hsb.mascot.greeted.v1:';
const SONGS_HINT_KEY = 'hsb.mascot.songsHint.v1';
const DRAG_THRESHOLD_PX = 5;

function readViewport(): MascotSize {
  if (typeof window === 'undefined') return { width: 1280, height: 800 };
  return { width: window.innerWidth, height: window.innerHeight };
}

function readLocalVisitMs(): number | null {
  try {
    if (typeof window === 'undefined') return null;
    const raw = window.localStorage.getItem(LOCAL_VISIT_STORAGE_KEY);
    const n = raw ? Number(raw) : NaN;
    return Number.isFinite(n) && n > 0 ? n : null;
  } catch {
    return null;
  }
}

function writeLocalVisitMs(ms: number) {
  try {
    if (typeof window === 'undefined') return;
    window.localStorage.setItem(LOCAL_VISIT_STORAGE_KEY, String(ms));
  } catch {
    /* ignore */
  }
}

export default function MascotWidget() {
  const view = useStore((s) => s.view);
  const user = useStore((s) => s.user);
  const meChecked = useStore((s) => s.meChecked);
  const masterVolume = useStore((s) => s.volume);
  const userId = user?.id ?? null;
  const accountKey = user ? `u:${user.id}` : 'guest';

  const desktopBootstrap = useDesktopStore((s) => s.bootstrap);
  const desktopSettings = useDesktopStore((s) => s.settings);
  const desktopAuth = useDesktopStore((s) => s.auth);
  const localSoundCache = useLocalSoundCache();

  const cachedSoundCount = useMemo(
    () =>
      Object.values(localSoundCache.cachedUsers).reduce(
        (sum, cat) => sum + (typeof cat.matchedFiles === 'number' ? cat.matchedFiles : 0),
        0,
      ),
    [localSoundCache.cachedUsers],
  );

  const [settings, setSettings] = useState<MascotSettings>(loadMascotSettings);
  const isCompactWorkspace = view === 'editor' || view === 'workshop' || view === 'beatmaps';
  const effectiveScale = resolveEffectiveScale(settings, isCompactWorkspace);
  const spriteSize = useMemo(() => resolveSpriteSize(effectiveScale), [effectiveScale]);

  const [viewport, setViewport] = useState<MascotSize>(readViewport);
  const [rawPos, setRawPos] = useState<MascotPoint>(() => {
    const vp = readViewport();
    const initialScale = resolveEffectiveScale(loadMascotSettings(), view === 'editor' || view === 'workshop' || view === 'beatmaps');
    const initialSize = resolveSpriteSize(initialScale);
    return loadSavedMascotPosition(vp, initialSize) ?? defaultMascotPosition(vp, initialSize);
  });
  const pos = useMemo(
    () => clampMascotPosition(rawPos, viewport, spriteSize),
    [rawPos, viewport, spriteSize],
  );

  const [isDragging, setIsDragging] = useState(false);
  const [liftedGlance, setLiftedGlance] = useState(false);
  const [isDodging, setIsDodging] = useState(false);
  const [mascotHover, setMascotHover] = useState(false);
  const [collapsed, setCollapsed] = useState<boolean>(() => loadMascotCollapsed(readViewport().width));

  const [inputOpen, setInputOpen] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [menuPos, setMenuPos] = useState<MascotPoint | null>(null);

  const [bubble, setBubble] = useState<BubbleState | null>(null);
  const [pageIndex, setPageIndex] = useState(0);
  const [completedPages, setCompletedPages] = useState<number[]>([]);
  const [revealProgress, setRevealProgress] = useState<{
    bubbleId: number;
    pageIndex: number;
    count: number;
  }>({ bubbleId: 0, pageIndex: 0, count: 0 });
  const [bubbleHover, setBubbleHover] = useState(false);

  const [blinking, setBlinking] = useState(false);
  const [mood, setMood] = useState<MascotMood>('normal');

  const [history, setHistory] = useState<MascotHistoryMessage[]>(() => loadScopedMascotHistory(userId));
  const [transcript, setTranscript] = useState<MascotChatEntry[]>([]);
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [stageLabel, setStageLabel] = useState('思考中…');
  const [selectedClarifyIds, setSelectedClarifyIds] = useState<string[]>([]);
  const [playingSoundKey, setPlayingSoundKey] = useState<string | null>(null);
  const [draggingSound, setDraggingSound] = useState(false);
  const [pendingQuietNotices, setPendingQuietNotices] = useState<PendingQuietNotice[]>([]);
  const [editorPlaying, setEditorPlaying] = useState<boolean>(() => getEditorAudioSnapshot().playing);

  const pages = useMemo(() => bubble?.pages ?? [], [bubble]);
  const safePageIndex = pages.length > 0 ? Math.min(pageIndex, pages.length - 1) : 0;
  const isMultiPage = pages.length > 1;
  const activePageText = pages[safePageIndex] ?? bubble?.text ?? '';
  const pageChars = useMemo(() => Array.from(activePageText), [activePageText]);
  const isInstantPage =
    !bubble ||
    bubble.kind === 'loading' ||
    bubble.kind === 'error' ||
    completedPages.includes(safePageIndex);
  const revealedCount = !bubble
    ? 0
    : isInstantPage
      ? pageChars.length
      : revealProgress.bubbleId === bubble.id && revealProgress.pageIndex === safePageIndex
        ? Math.min(pageChars.length, revealProgress.count)
        : 0;
  const revealedText = useMemo(() => pageChars.slice(0, revealedCount).join(''), [pageChars, revealedCount]);
  const speaking = Boolean(
    bubble &&
      !isInstantPage &&
      pageChars.length > 0 &&
      revealedCount < pageChars.length,
  );
  const effectiveBlinking = !collapsed && !speaking && !sending && blinking;

  const audioRef = useRef<HTMLAudioElement | null>(null);
  const lastPresetRef = useRef<string | null>(null);
  const pendingFollowUpRef = useRef<MascotLineResult | null>(null);
  const bubbleSeqRef = useRef(0);
  const entrySeqRef = useRef(0);
  const requestGenRef = useRef(0);
  const absenceDaysRef = useRef<number | null>(null);
  const announcedIssuesRef = useRef<Set<string>>(new Set());
  const dismissedQuietKeysRef = useRef<Set<string>>(new Set());
  const lastSoundBanterAtRef = useRef(0);
  const lastIssueNoticeAtRef = useRef(0);
  const lastDragBanterAtRef = useRef(0);
  const pokeTimestampsRef = useRef<number[]>([]);
  const prevAccountKeyRef = useRef<string>(accountKey);
  const dragRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    originX: number;
    originY: number;
    lastX: number;
    lastTime: number;
    tiltDeg: number;
    decayTimer: number | null;
    moved: boolean;
  } | null>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const suppressNextClickRef = useRef(false);
  const posRef = useRef(pos);
  const bubbleRef = useRef(bubble);
  const settingsRef = useRef(settings);
  const sendingRef = useRef(sending);
  const collapsedRef = useRef(collapsed);
  const drawerOpenRef = useRef(drawerOpen);
  const editorPlayingRef = useRef(editorPlaying);
  const inputRef = useRef<HTMLInputElement>(null);
  const inputBarRef = useRef<HTMLFormElement>(null);
  const bubbleElRef = useRef<HTMLDivElement>(null);
  const inputHoverRef = useRef(false);
  const quickChatBtnRef = useRef<HTMLButtonElement>(null);
  const quickDrawerBtnRef = useRef<HTMLButtonElement>(null);
  const quickCollapseBtnRef = useRef<HTMLButtonElement>(null);
  const persistCollapsedRef = useRef(false);
  const prevNarrowRef = useRef(readViewport().width <= 768);
  const hoverLeaveTimerRef = useRef<number | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const settingsRefEl = useRef<HTMLDivElement>(null);
  const abortRef = useRef<AbortController | null>(null);
  const lastChattedBeatmapKeyRef = useRef('');
  const lastChattedDiffVersionRef = useRef('');

  useEffect(() => { posRef.current = pos; }, [pos]);
  useEffect(() => { bubbleRef.current = bubble; }, [bubble]);
  useEffect(() => {
    settingsRef.current = settings;
    saveMascotSettings(settings);
  }, [settings]);
  useEffect(() => { sendingRef.current = sending; }, [sending]);
  useEffect(() => {
    collapsedRef.current = collapsed;
    if (!persistCollapsedRef.current) return;
    persistCollapsedRef.current = false;
    if (readViewport().width > 768) {
      saveMascotCollapsed(collapsed);
    }
  }, [collapsed]);

  const setUserCollapsed = useCallback((next: boolean) => {
    persistCollapsedRef.current = true;
    setCollapsed(next);
  }, []);
  useEffect(() => { drawerOpenRef.current = drawerOpen; }, [drawerOpen]);
  useEffect(() => { editorPlayingRef.current = editorPlaying; }, [editorPlaying]);

  useEffect(() => {
    return subscribeEditorAudio(() => {
      setEditorPlaying(getEditorAudioSnapshot().playing);
    });
  }, []);

  useEffect(() => {
    const onResize = () => {
      const next = readViewport();
      setViewport(next);
      const isNarrow = next.width <= 768;
      if (isNarrow !== prevNarrowRef.current) {
        prevNarrowRef.current = isNarrow;
        setCollapsed(loadMascotCollapsed(next.width));
      }
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  useEffect(() => {
    saveScopedMascotHistory(userId, history);
  }, [userId, history]);

  // 账号切换或登出时立即隔离并重置十云会话状态
  useEffect(() => {
    if (prevAccountKeyRef.current === accountKey) return;
    prevAccountKeyRef.current = accountKey;
    requestGenRef.current += 1;
    abortRef.current?.abort();
    clearEditorMascotGeometryPreview();
    setSending(false);
    setBubble(null);
    setTranscript([]);
    setPendingQuietNotices([]);
    setSelectedClarifyIds([]);
    pendingFollowUpRef.current = null;
    lastChattedBeatmapKeyRef.current = '';
    lastChattedDiffVersionRef.current = '';
    setHistory(loadScopedMascotHistory(userId));
  }, [accountKey, userId]);

  useEffect(() => {
    if (!isDragging || collapsed || speaking || (bubble !== null && (mood === 'shy' || mood === 'speechless'))) {
      return;
    }
    let alive = true;
    let t1: number | null = null;
    let t2: number | null = null;
    const scheduleGlance = () => {
      const delay = 1600 + Math.floor(Math.random() * 1400);
      t1 = window.setTimeout(() => {
        if (!alive) return;
        setLiftedGlance(true);
        const hold = 700 + Math.floor(Math.random() * 400);
        t2 = window.setTimeout(() => {
          if (!alive) return;
          setLiftedGlance(false);
          scheduleGlance();
        }, hold);
      }, delay);
    };
    scheduleGlance();
    return () => {
      alive = false;
      if (t1 !== null) window.clearTimeout(t1);
      if (t2 !== null) window.clearTimeout(t2);
    };
  }, [isDragging, collapsed, speaking, bubble, mood]);

  useEffect(() => {
    if (collapsed || speaking || sending) return;
    let alive = true;
    let t1: number | null = null;
    let t2: number | null = null;
    let t3: number | null = null;
    let t4: number | null = null;

    const scheduleNext = () => {
      const delay = 2600 + Math.floor(Math.random() * 4200);
      t1 = window.setTimeout(() => {
        if (!alive) return;
        setBlinking(true);
        t2 = window.setTimeout(() => {
          if (!alive) return;
          setBlinking(false);
          if (Math.random() < 0.18) {
            t3 = window.setTimeout(() => {
              if (!alive) return;
              setBlinking(true);
              t4 = window.setTimeout(() => {
                if (!alive) return;
                setBlinking(false);
                scheduleNext();
              }, 115);
            }, 110);
          } else {
            scheduleNext();
          }
        }, 125);
      }, delay);
    };

    scheduleNext();
    return () => {
      alive = false;
      if (t1 !== null) window.clearTimeout(t1);
      if (t2 !== null) window.clearTimeout(t2);
      if (t3 !== null) window.clearTimeout(t3);
      if (t4 !== null) window.clearTimeout(t4);
    };
  }, [collapsed, speaking, sending]);

  useEffect(() => {
    if (!bubble || isInstantPage) return;
    const total = pageChars.length;
    if (total === 0) return;

    const targetId = bubble.id;
    const targetPage = safePageIndex;
    let idx = 0;
    const stepMs = Math.max(18, Math.min(36, Math.floor(1700 / total)));
    const timer = window.setInterval(() => {
      idx += 1;
      setRevealProgress({ bubbleId: targetId, pageIndex: targetPage, count: idx });
      if (idx >= total) {
        window.clearInterval(timer);
        setCompletedPages((prev) => (prev.includes(targetPage) ? prev : [...prev, targetPage]));
      }
    }, stepMs);
    return () => window.clearInterval(timer);
  }, [bubble, isInstantPage, pageChars.length, safePageIndex]);

  const stopBubbleAudio = useCallback(() => {
    const audio = audioRef.current;
    if (audio) {
      audio.pause();
      audio.removeAttribute('src');
      audioRef.current = null;
      releaseAudition('mascot-audition');
    }
    setPlayingSoundKey(null);
  }, []);

  useEffect(() => {
    if (audioRef.current) audioRef.current.volume = masterVolume;
  }, [masterVolume]);

  useEffect(() => {
    return () => {
      const audio = audioRef.current;
      if (audio) {
        audio.pause();
        audio.removeAttribute('src');
        audioRef.current = null;
        releaseAudition('mascot-audition');
      }
    };
  }, []);

  const togglePlayBubbleSound = useCallback(
    (sound: MascotPlayableSound) => {
      if (playingSoundKey === sound.entryKey) {
        stopBubbleAudio();
        return;
      }
      stopBubbleAudio();
      claimAudition('mascot-audition', stopBubbleAudio);
      const audio = new Audio(sound.streamUrl);
      audio.preload = 'auto';
      audio.volume = useStore.getState().volume;
      audioRef.current = audio;
      setPlayingSoundKey(sound.entryKey);
      audio.onended = () => {
        if (audioRef.current === audio) {
          audioRef.current = null;
          releaseAudition('mascot-audition');
          setPlayingSoundKey(null);
        }
      };
      audio.onerror = () => {
        if (audioRef.current === audio) {
          audioRef.current = null;
          releaseAudition('mascot-audition');
          setPlayingSoundKey(null);
          toast.error('试听加载失败');
        }
      };
      void audio.play().catch((err: unknown) => {
        if (audioRef.current === audio) {
          audioRef.current = null;
          releaseAudition('mascot-audition');
          setPlayingSoundKey(null);
          if (!(err instanceof DOMException && err.name === 'AbortError')) {
            toast.error('试听加载失败');
          }
        }
      });
    },
    [playingSoundKey, stopBubbleAudio],
  );

  useEffect(() => {
    const pinnedForEdit = Boolean(
      bubble?.pinned ||
        bubble?.clarification ||
        (bubble?.editProposal &&
          (bubble.editStatus === 'pending' || bubble.editStatus === 'applying' || bubble.editStatus === 'applied')),
    );
    if (
      !bubble ||
      bubble.kind === 'loading' ||
      speaking ||
      isMultiPage ||
      pinnedForEdit ||
      bubbleHover ||
      playingSoundKey !== null ||
      draggingSound
    ) {
      return;
    }
    const hasInteractiveCards =
      (bubble.sounds?.length ?? 0) > 0 ||
      (bubble.localBeatmaps?.length ?? 0) > 0 ||
      (bubble.localSkins?.length ?? 0) > 0 ||
      (bubble.quickActions?.length ?? 0) > 0;
    const delay = hasInteractiveCards
      ? 12000
      : bubble.kind === 'preset'
        ? 4500
        : bubble.kind === 'error'
          ? 5000
          : bubble.kind === 'proactive'
            ? 6500
            : Math.min(10000, Math.max(5500, 4200 + bubble.text.length * 45));
    const timer = window.setTimeout(() => {
      stopBubbleAudio();
      setDraggingSound(false);
      setBubble(null);
    }, delay);
    return () => window.clearTimeout(timer);
  }, [bubble, speaking, isMultiPage, bubbleHover, playingSoundKey, draggingSound, stopBubbleAudio]);

  const showBubble = useCallback(
    (
      text: string,
      kind: BubbleState['kind'],
      options?: {
        sweat?: boolean;
        pinned?: boolean;
        quietNoticeKey?: string;
        jumpTargets?: MascotBubbleJumpTarget[];
        sounds?: MascotPlayableSound[];
        localBeatmaps?: MascotLocalBeatmapCardLike[];
        localSkins?: MascotLocalSkinCardLike[];
        quickActions?: MascotDesktopQuickActionLike[];
        clarification?: MascotClarificationRequest;
        editProposal?: MascotEditProposal;
        editPreview?: MascotEditPreview | null;
      },
    ) => {
      stopBubbleAudio();
      setDraggingSound(false);
      setSelectedClarifyIds([]);
      if (!options?.editProposal) {
        clearEditorMascotGeometryPreview();
      }
      if (kind !== 'preset') {
        pendingFollowUpRef.current = null;
      }
      bubbleSeqRef.current += 1;
      const nextId = bubbleSeqRef.current;
      const nextPages =
        kind === 'loading' || kind === 'error'
          ? [text]
          : kind === 'reply'
            ? paginateMascotReply(text, { sanitize: true })
            : text.length > 120
              ? paginateMascotReply(text, { sanitize: false })
              : [text];
      setPageIndex(0);
      setCompletedPages([]);
      setRevealProgress({ bubbleId: nextId, pageIndex: 0, count: 0 });
      setBubble({
        id: nextId,
        text,
        pages: nextPages,
        kind,
        sweat: options?.sweat,
        pinned: options?.pinned,
        quietNoticeKey: options?.quietNoticeKey,
        jumpTargets: options?.jumpTargets,
        sounds: options?.sounds,
        localBeatmaps: options?.localBeatmaps,
        localSkins: options?.localSkins,
        quickActions: options?.quickActions,
        clarification: options?.clarification,
        editProposal: options?.editProposal,
        editPreview: options?.editPreview,
        editStatus: options?.editProposal ? 'pending' : undefined,
      });
    },
    [stopBubbleAudio],
  );

  const enqueueQuietNotice = useCallback((notice: PendingQuietNotice) => {
    if (dismissedQuietKeysRef.current.has(notice.key)) return;
    setPendingQuietNotices((prev) => {
      if (prev.some((n) => n.key === notice.key)) return prev;
      return [...prev, notice].slice(-5);
    });
  }, []);

  const isEditorQuietMode = useCallback(() => {
    if (view !== 'editor') return false;
    if (editorPlayingRef.current || drawerOpenRef.current) return true;
    if (typeof document !== 'undefined' && (editorInputBlocked(document) || document.querySelector('[data-hsb-select-content]'))) {
      return true;
    }
    return false;
  }, [view]);

  const runLocalSnapCheck = useCallback(
    async (
      userQuery?: string,
      options?: {
        appendUserMessage?: string;
      },
    ) => {
      const userTextForHistory = options?.appendUserMessage?.trim() || userQuery?.trim() || '';
      if (options?.appendUserMessage?.trim()) {
        entrySeqRef.current += 1;
        setTranscript((prev) =>
          appendTranscriptEntry(prev, {
            id: entrySeqRef.current,
            role: 'user',
            text: options.appendUserMessage!.trim(),
            createdAt: Date.now(),
          }),
        );
      }

      const deliverSnapReply = (
        replyText: string,
        bubbleKind: BubbleState['kind'],
        nextMood: MascotMood,
        replyOptions?: {
          sweat?: boolean;
          jumpTargets?: MascotBubbleJumpTarget[];
          editProposal?: MascotEditProposal;
          editPreview?: MascotEditPreview | null;
        },
      ) => {
        setMood(nextMood);
        if (!replyOptions?.editProposal) {
          clearEditorMascotGeometryPreview();
        }
        entrySeqRef.current += 1;
        setTranscript((prev) =>
          appendTranscriptEntry(prev, {
            id: entrySeqRef.current,
            role: 'assistant',
            text: replyText,
            createdAt: Date.now(),
            mood: nextMood,
            sweat: replyOptions?.sweat,
            jumpTargets: replyOptions?.jumpTargets,
            editProposal: replyOptions?.editProposal,
            editPreview: replyOptions?.editPreview,
            editStatus: replyOptions?.editProposal ? 'pending' : undefined,
          }),
        );
        if (userTextForHistory) {
          setHistory((prev) =>
            [
              ...prev,
              { role: 'user' as const, content: userTextForHistory },
              { role: 'assistant' as const, content: replyText },
            ].slice(-MAX_MASCOT_HISTORY_ITEMS),
          );
        }
        if (!drawerOpenRef.current) {
          showBubble(replyText, bubbleKind, replyOptions);
        }
      };

      const explicitDivisors = (() => {
        if (!userQuery) return undefined;
        const matches = [...userQuery.matchAll(/1\/(16|12|9|8|7|6|5|4|3|2|1)\b/g)]
          .map((m) => Number(m[1]))
          .filter((n) => Number.isFinite(n));
        return matches.length > 0 ? [...new Set(matches)] : undefined;
      })();

      const mapset = await readEditorMapsetSnapshotForMascot(userQuery);
      const curDiff = mapset?.difficulties.find((d) => d.isCurrent) ?? mapset?.difficulties[0];
      if (!mapset || !curDiff) {
        deliverSnapReply('现在还没打开谱面呢，先载入一张图再让我帮你查吧。', 'preset', 'speechless', { sweat: true });
        return;
      }
      if (curDiff.redLineCount === 0) {
        deliverSnapReply('当前难度还没有红线，先定好基准 BPM 才能判断节拍线对齐。', 'preset', 'speechless', {
          sweat: true,
        });
        return;
      }

      const customSnap = explicitDivisors ? inspectEditorCurrentSnapForMascot(explicitDivisors) : null;
      const samples = customSnap?.samples ?? curDiff.unsnappedSamples ?? [];
      const count = customSnap?.totalIssues ?? curDiff.unsnappedCount ?? 0;

      if (count === 0) {
        deliverSnapReply(
          explicitDivisors
            ? `按 1/${explicitDivisors.join('、1/')} 扫了一遍「${curDiff.version}」，没有发现脱拍物件。`
            : `难度「${curDiff.version}」我从头到尾扫了一遍，圆圈、滑条头尾和转盘起止都老老实实卡在节拍线上。`,
          'preset',
          'happy',
        );
        return;
      }

      const seenMs = new Set<number>();
      const jumpTargets: MascotBubbleJumpTarget[] = [];
      for (const item of samples) {
        if (seenMs.has(item.timeMs) || jumpTargets.length >= 4) break;
        seenMs.add(item.timeMs);
        jumpTargets.push({
          timeMs: item.timeMs,
          label: `跳到 ${item.timestamp}`,
        });
      }

      const samplePreview = samples
        .slice(0, 4)
        .map((s) => `${s.timestamp} ${s.partLabel}(偏${Math.round(s.offsetMs)}ms)`)
        .join('、');

      const proposal: MascotEditProposal = {
        id: `snap_${Date.now().toString(36)}`,
        title: explicitDivisors
          ? `按 1/${explicitDivisors.join(' / 1/')} 一键对齐时间轴`
          : '一键对齐脱拍物件到时间轴',
        summary: [
          `在「${curDiff.version}」检测到 ${count} 处脱拍（圆圈 / 滑条头尾 / 转盘起止）`,
          explicitDivisors
            ? `将按指定细分 1/${explicitDivisors.join('、1/')} 对齐物件时间与滑条/转盘长度`
            : '默认优先吸附常用合法细分，同步修正滑条尾与转盘终点并支持随时撤销',
        ],
        operations: [
          {
            op: 'snap_objects',
            targetDifficulties: 'current',
            ...(explicitDivisors ? { divisors: explicitDivisors } : {}),
          },
        ],
      };

      const editPreview = await previewEditorMascotEdit(proposal);
      deliverSnapReply(
        `在「${curDiff.version}」抓到 ${count} 处没对齐节拍线：${samplePreview}${count > 4 ? ' 等' : ''}。点时间点可以跳过去，或者直接点下面一键对齐。`,
        'reply',
        'speechless',
        {
          sweat: true,
          jumpTargets,
          editProposal: proposal,
          editPreview,
        },
      );
    },
    [showBubble],
  );

  const finishCurrentPageReveal = useCallback(() => {
    if (!bubble || !speaking) return;
    setRevealProgress({ bubbleId: bubble.id, pageIndex: safePageIndex, count: pageChars.length });
    setCompletedPages((prev) => (prev.includes(safePageIndex) ? prev : [...prev, safePageIndex]));
  }, [bubble, speaking, safePageIndex, pageChars.length]);

  const goToPage = useCallback(
    (nextIndex: number) => {
      if (!bubble || pages.length <= 1) return;
      const clamped = Math.max(0, Math.min(pages.length - 1, nextIndex));
      if (clamped === safePageIndex) return;
      setCompletedPages((prev) => (prev.includes(safePageIndex) ? prev : [...prev, safePageIndex]));
      setPageIndex(clamped);
      if (!completedPages.includes(clamped)) {
        setRevealProgress({ bubbleId: bubble.id, pageIndex: clamped, count: 0 });
      }
    },
    [bubble, pages.length, safePageIndex, completedPages],
  );

  useEffect(() => {
    if (!meChecked) return;
    const identity = user ? `u:${user.id}` : 'guest';
    const sessionKey = `${GREETED_SESSION_PREFIX}${identity}`;
    const lastLocal = readLocalVisitMs();
    writeLocalVisitMs(Date.now());

    if (!settingsRef.current.greetOnVisit || collapsedRef.current) return;
    try {
      if (window.sessionStorage.getItem(sessionKey) === '1') return;
    } catch {
      /* ignore */
    }

    const greeting = pickVisitGreeting({
      username: user?.username ?? null,
      previousSeenAt: user?.previous_seen_at ?? null,
      lastLocalVisitMs: lastLocal,
      isGuest: !user,
    });
    if (!greeting) return;

    absenceDaysRef.current = greeting.absenceDays;
    try {
      window.sessionStorage.setItem(sessionKey, '1');
    } catch {
      /* ignore */
    }

    const timer = window.setTimeout(() => {
      if (collapsedRef.current || sendingRef.current || bubbleRef.current !== null || drawerOpenRef.current) return;
      setMood(greeting.mood);
      showBubble(greeting.text, 'proactive', { sweat: greeting.sweat });
    }, 900);
    return () => window.clearTimeout(timer);
  }, [meChecked, user, showBubble]);

  useEffect(() => {
    if (view !== 'beatmaps' || !desktopBootstrap || desktopSettings.localSongsFolder) return;
    if (collapsedRef.current || sendingRef.current) return;
    try {
      if (window.sessionStorage.getItem(SONGS_HINT_KEY) === '1') return;
      window.sessionStorage.setItem(SONGS_HINT_KEY, '1');
    } catch {
      /* ignore */
    }
    const timer = window.setTimeout(() => {
      if (collapsedRef.current || sendingRef.current || bubbleRef.current !== null || drawerOpenRef.current) return;
      setMood('speechless');
      showBubble('还没指定 osu! 的 Songs 目录呢，先去设置里选好，我才能帮你翻本地图。', 'proactive', {
        sweat: true,
        quickActions: [{ id: 'hint-set', label: '去客户端设置', kind: 'open-settings' }],
      });
    }, 600);
    return () => window.clearTimeout(timer);
  }, [view, desktopBootstrap, desktopSettings.localSongsFolder, showBubble]);

  // 编辑器谱面主动检查（播放/弹窗时自动降噪为角标）
  useEffect(() => {
    return subscribeEditorMascotState((editorState) => {
      if (!editorState.active || !settingsRef.current.editorChecks || collapsedRef.current) return;
      if (sendingRef.current) return;
      const cur = bubbleRef.current;
      if (cur && (cur.kind === 'reply' || cur.kind === 'loading')) return;

      const { issueCooldownMs } = chatterConfig(settingsRef.current.chatterLevel);
      const now = Date.now();
      if (now - lastIssueNoticeAtRef.current < issueCooldownMs) return;

      const unseen = editorState.issues.find(
        (issue) => !announcedIssuesRef.current.has(`${editorState.beatmapKey}::${issue.signature}`),
      );
      if (!unseen) return;

      const noticeKey = `${editorState.beatmapKey}::${unseen.signature}`;
      announcedIssuesRef.current.add(noticeKey);
      lastIssueNoticeAtRef.current = now;
      const line = pickBeatmapIssueLine(unseen);
      const jumpTargets: MascotBubbleJumpTarget[] = [
        {
          timeMs: unseen.firstTimeMs,
          objectId: unseen.firstObjectId,
          label: `跳到 ${formatEditorTimestamp(unseen.firstTimeMs)}`,
        },
      ];
      if (unseen.kind === 'unsnapped-objects') {
        const proposal: MascotEditProposal = {
          id: `snap_proactive_${Date.now().toString(36)}`,
          title: '一键对齐脱拍物件到时间轴',
          summary: [
            `检测到 ${unseen.count} 处物件或滑条尾脱拍（位置如 ${formatEditorTimestamp(unseen.firstTimeMs)}）`,
            '优先吸附常用节拍细分并保留撤销历史',
          ],
          operations: [{ op: 'snap_objects', targetDifficulties: 'current' }],
        };
        void previewEditorMascotEdit(proposal).then((editPreview) => {
          if (sendingRef.current) return;
          if (isEditorQuietMode()) {
            enqueueQuietNotice({
              key: noticeKey,
              text: line.text,
              mood: line.mood,
              sweat: line.sweat,
              jumpTargets,
              editProposal: proposal,
              editPreview,
            });
            return;
          }
          setMood(line.mood);
          showBubble(line.text, 'proactive', {
            sweat: line.sweat,
            quietNoticeKey: noticeKey,
            jumpTargets,
            editProposal: proposal,
            editPreview,
          });
        });
        return;
      }
      if (isEditorQuietMode()) {
        enqueueQuietNotice({
          key: noticeKey,
          text: line.text,
          mood: line.mood,
          sweat: line.sweat,
          jumpTargets,
        });
        return;
      }
      setMood(line.mood);
      showBubble(line.text, 'proactive', {
        sweat: line.sweat,
        quietNoticeKey: noticeKey,
        jumpTargets,
      });
    });
  }, [showBubble, isEditorQuietMode, enqueueQuietNotice]);

  // 选音效随机吐槽（播放/弹窗时自动降噪）
  useEffect(() => {
    return subscribeMascotSoundEvent((event) => {
      if (!settingsRef.current.soundBanter || collapsedRef.current) return;
      if (sendingRef.current || isEditorQuietMode()) return;
      const cur = bubbleRef.current;
      if (cur && (cur.kind === 'reply' || cur.kind === 'loading')) return;

      const { soundChance, soundCooldownMs } = chatterConfig(settingsRef.current.chatterLevel);
      const now = Date.now();
      if (now - lastSoundBanterAtRef.current < soundCooldownMs) return;
      if (Math.random() >= soundChance) return;

      lastSoundBanterAtRef.current = now;
      const line = pickSoundBanter(event);
      setMood(line.mood);
      showBubble(line.text, 'proactive', { sweat: line.sweat });
    });
  }, [showBubble, isEditorQuietMode]);

  // 全局 Alt+/ 快捷键唤起/收起迷你对话抽屉
  useEffect(() => {
    const onGlobalKey = (e: KeyboardEvent) => {
      if (e.altKey && !e.ctrlKey && !e.metaKey && e.code === 'Slash') {
        if (e.target instanceof HTMLElement && isTypingTarget(e.target, e.key)) {
          if (!e.target.closest('.hsb-mascot-drawer, .hsb-mascot-input-bar')) return;
        }
        e.preventDefault();
        e.stopPropagation();
        if (collapsedRef.current) {
          setUserCollapsed(false);
          setDrawerOpen(true);
          setInputOpen(false);
          return;
        }
        setMenuPos(null);
        setSettingsOpen(false);
        setInputOpen(false);
        setDrawerOpen((prev) => !prev);
      }
    };
    window.addEventListener('keydown', onGlobalKey, true);
    return () => window.removeEventListener('keydown', onGlobalKey, true);
  }, [setUserCollapsed]);

  // 分层 Esc 关闭（优先逐层关闭十云面板，不穿透到编辑器或退出弹窗）
  useEffect(() => {
    const hasOpen = Boolean(menuPos || settingsOpen || inputOpen || drawerOpen || bubble);
    if (!hasOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (document.querySelector('[data-hsb-select-content]')) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      if (menuPos) {
        setMenuPos(null);
      } else if (settingsOpen) {
        setSettingsOpen(false);
      } else if (inputOpen) {
        setInputOpen(false);
      } else if (drawerOpen) {
        setDrawerOpen(false);
      } else if (bubble) {
        requestGenRef.current += 1;
        abortRef.current?.abort();
        clearEditorMascotGeometryPreview();
        stopBubbleAudio();
        setDraggingSound(false);
        setBubble(null);
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [menuPos, settingsOpen, inputOpen, drawerOpen, bubble, stopBubbleAudio]);

  // 右键菜单 & 设置弹窗外部点击关闭
  useEffect(() => {
    if (!menuPos && !settingsOpen) return;
    const onDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (menuRef.current && menuRef.current.contains(target)) return;
      if (settingsRefEl.current && settingsRefEl.current.contains(target)) return;
      setMenuPos(null);
      setSettingsOpen(false);
    };
    window.addEventListener('pointerdown', onDown, true);
    return () => window.removeEventListener('pointerdown', onDown, true);
  }, [menuPos, settingsOpen]);

  useEffect(
    () => () => {
      abortRef.current?.abort();
      clearEditorMascotGeometryPreview();
    },
    [],
  );

  useEffect(() => {
    if (view !== 'editor') {
      clearEditorMascotGeometryPreview();
    }
  }, [view]);

  useEffect(
    () => () => {
      if (hoverLeaveTimerRef.current !== null) {
        window.clearTimeout(hoverLeaveTimerRef.current);
      }
    },
    [],
  );

  useEffect(() => {
    if (!inputOpen) {
      inputHoverRef.current = false;
      return;
    }
    const onDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (inputHoverRef.current) return;
      if (inputBarRef.current && target && inputBarRef.current.contains(target)) return;
      if (quickChatBtnRef.current && target && quickChatBtnRef.current.contains(target)) return;
      if (quickDrawerBtnRef.current && target && quickDrawerBtnRef.current.contains(target)) return;
      if (quickCollapseBtnRef.current && target && quickCollapseBtnRef.current.contains(target)) return;
      if (bubbleElRef.current && target && bubbleElRef.current.contains(target)) return;
      setInputOpen(false);
    };
    window.addEventListener('pointerdown', onDown, true);
    return () => window.removeEventListener('pointerdown', onDown, true);
  }, [inputOpen]);

  const handleMascotPointerEnter = useCallback(() => {
    if (hoverLeaveTimerRef.current !== null) {
      window.clearTimeout(hoverLeaveTimerRef.current);
      hoverLeaveTimerRef.current = null;
    }
    setMascotHover(true);
  }, []);

  const handleMascotPointerLeave = useCallback(() => {
    if (hoverLeaveTimerRef.current !== null) {
      window.clearTimeout(hoverLeaveTimerRef.current);
    }
    hoverLeaveTimerRef.current = window.setTimeout(() => {
      hoverLeaveTimerRef.current = null;
      setMascotHover(false);
    }, 220);
  }, []);

  const triggerRandomLine = useCallback(() => {
    if (sending) return;
    const poke = nextPokeReaction(pokeTimestampsRef.current);
    pokeTimestampsRef.current = poke.timestamps;
    if (poke.tier === 'dodge') {
      setIsDodging(true);
      window.setTimeout(() => setIsDodging(false), 380);
    }
    if (poke.line) {
      pendingFollowUpRef.current = null;
      lastPresetRef.current = poke.line.text;
      setMood(poke.line.mood);
      showBubble(poke.line.text, 'preset', { sweat: poke.line.sweat });
      return;
    }

    const queued = pendingFollowUpRef.current;
    if (queued) {
      pendingFollowUpRef.current = null;
      lastPresetRef.current = queued.text;
      setMood(queued.mood);
      showBubble(queued.text, 'preset', { sweat: queued.sweat });
      return;
    }
    const line = pickRandomMascotLine(view, lastPresetRef.current);
    pendingFollowUpRef.current = line.followUp ?? null;
    lastPresetRef.current = line.text;
    setMood(line.mood);
    showBubble(line.text, 'preset', { sweat: line.sweat });
  }, [sending, view, showBubble]);

  const handlePointerDown = (e: ReactPointerEvent<HTMLButtonElement>) => {
    if (e.button !== 0) return;
    dragRef.current = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      originX: posRef.current.x,
      originY: posRef.current.y,
      lastX: e.clientX,
      lastTime: performance.now(),
      tiltDeg: 0,
      decayTimer: null,
      moved: false,
    };
  };

  const handlePointerMove = (e: ReactPointerEvent<HTMLButtonElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    const dx = e.clientX - drag.startX;
    const dy = e.clientY - drag.startY;
    if (!drag.moved) {
      if (Math.hypot(dx, dy) < DRAG_THRESHOLD_PX) return;
      drag.moved = true;
      setIsDragging(true);
      setMascotHover(false);
      setMenuPos(null);
      setSettingsOpen(false);
      try {
        e.currentTarget.setPointerCapture(e.pointerId);
      } catch {
        /* ignore */
      }
    }
    const now = performance.now();
    const dt = now - drag.lastTime;
    const dxStep = e.clientX - drag.lastX;
    drag.lastX = e.clientX;
    drag.lastTime = now;
    drag.tiltDeg = computeDragSwayDeg(dxStep, dt, drag.tiltDeg);
    stageRef.current?.style.setProperty('--mascot-drag-tilt', `${drag.tiltDeg.toFixed(2)}deg`);
    if (drag.decayTimer !== null) {
      window.clearTimeout(drag.decayTimer);
    }
    drag.decayTimer = window.setTimeout(() => {
      if (dragRef.current === drag) {
        drag.tiltDeg = 0;
        drag.decayTimer = null;
        stageRef.current?.style.setProperty('--mascot-drag-tilt', '0deg');
      }
    }, 140);
    const next = clampMascotPosition(
      { x: drag.originX + dx, y: drag.originY + dy },
      viewport,
      spriteSize,
    );
    setRawPos(next);
  };

  const finishDrag = (e: ReactPointerEvent<HTMLButtonElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    if (drag.decayTimer !== null) {
      window.clearTimeout(drag.decayTimer);
      drag.decayTimer = null;
    }
    dragRef.current = null;
    stageRef.current?.style.setProperty('--mascot-drag-tilt', '0deg');
    if (drag.moved) {
      suppressNextClickRef.current = true;
      setIsDragging(false);
      if (bubbleRef.current === null) {
        setMood('normal');
      }
      saveMascotPosition(posRef.current);
      const now = Date.now();
      if (
        !sendingRef.current &&
        bubbleRef.current === null &&
        !drawerOpenRef.current &&
        now - lastDragBanterAtRef.current > 20_000
      ) {
        const dropLine = pickDragDropLine();
        if (dropLine) {
          lastDragBanterAtRef.current = now;
          setMood(dropLine.mood);
          showBubble(dropLine.text, 'preset', { sweat: dropLine.sweat });
        }
      }
      try {
        if (e.currentTarget.hasPointerCapture(e.pointerId)) {
          e.currentTarget.releasePointerCapture(e.pointerId);
        }
      } catch {
        /* ignore */
      }
    }
  };

  const handleMascotClick = () => {
    if (suppressNextClickRef.current) {
      suppressNextClickRef.current = false;
      return;
    }
    setMenuPos(null);
    if (bubble && !drawerOpen) {
      if (bubble.kind === 'loading') return;
      if (isMultiPage && safePageIndex < pages.length - 1) {
        goToPage(safePageIndex + 1);
        return;
      }
      if (isMultiPage || bubble.kind === 'reply' || bubble.kind === 'proactive' || bubble.kind === 'error') {
        clearEditorMascotGeometryPreview();
        stopBubbleAudio();
        setDraggingSound(false);
        setBubble(null);
        return;
      }
    }
    triggerRandomLine();
  };

  const handleContextMenu = (e: ReactMouseEvent<HTMLButtonElement>) => {
    e.preventDefault();
    setSettingsOpen(false);
    setMenuPos({ x: e.clientX, y: e.clientY });
  };

  useLayoutEffect(() => {
    if (!menuPos || !menuRef.current) return;
    const rect = menuRef.current.getBoundingClientRect();
    const clamped = clampMenuPosition(
      menuPos,
      { width: Math.ceil(rect.width), height: Math.ceil(rect.height) },
      viewport,
    );
    menuRef.current.style.left = `${clamped.x}px`;
    menuRef.current.style.top = `${clamped.y}px`;
  }, [menuPos, viewport]);

  const toggleInputBar = () => {
    setMenuPos(null);
    setSettingsOpen(false);
    setDrawerOpen(false);
    if (inputOpen) {
      setInputOpen(false);
      return;
    }
    setInputOpen(true);
    window.setTimeout(() => inputRef.current?.focus(), 0);
  };

  const toggleDrawer = () => {
    setMenuPos(null);
    setSettingsOpen(false);
    setInputOpen(false);
    setDrawerOpen((prev) => !prev);
  };

  const resetPosition = () => {
    setMenuPos(null);
    clearSavedMascotPosition();
    setRawPos(defaultMascotPosition(viewport, spriteSize));
  };

  const openHelpForCurrentPage = () => {
    setMenuPos(null);
    setSettingsOpen(false);
    if (view === 'editor' && openEditorHelpFromMascot()) return;
    emitDesktopHostMessage({ type: 'openHelp' });
  };

  const stopCurrentGeneration = useCallback(() => {
    requestGenRef.current += 1;
    abortRef.current?.abort();
    setSending(false);
    setStageLabel('');
    if (bubbleRef.current?.kind === 'loading') {
      setBubble(null);
    }
  }, []);

  const clearAllMemory = useCallback(() => {
    requestGenRef.current += 1;
    abortRef.current?.abort();
    clearEditorMascotGeometryPreview();
    setSending(false);
    setStageLabel('');
    pendingFollowUpRef.current = null;
    lastChattedBeatmapKeyRef.current = '';
    lastChattedDiffVersionRef.current = '';
    setHistory([]);
    setTranscript([]);
    clearScopedMascotHistory(userId);
    setMood('normal');
    if (!drawerOpenRef.current) {
      showBubble('忘掉了。', 'preset');
    }
  }, [userId, showBubble]);

  const sendMessageText = async (rawText: string, sentAt: number) => {
    const text = rawText.trim();
    if (!text || sending) return;

    if (isDirectConfirmEditCommand(text)) {
      const activeBubble = bubbleRef.current;
      const lastTranscript = transcript[transcript.length - 1];
      const pendingCandidate = !drawerOpenRef.current
        ? activeBubble?.editProposal && activeBubble.editStatus === 'pending'
          ? activeBubble
          : null
        : lastTranscript?.role === 'assistant' &&
            lastTranscript.editProposal &&
            lastTranscript.editStatus === 'pending'
          ? lastTranscript
          : null;
      if (pendingCandidate?.editProposal) {
        setDraft('');
        if (pendingCandidate.editPreview?.canApply) {
          void handleConfirmEdit(pendingCandidate.id, pendingCandidate.editProposal);
          return;
        }
        if (pendingCandidate.editPreview?.blockedReason === 'sound_mode_locked') {
          toast.info('当前在音效专注模式，请先点下方「切到物件编辑模式」再应用');
          return;
        }
        if (pendingCandidate.editPreview?.blockedMessage) {
          toast.info(pendingCandidate.editPreview.blockedMessage);
          return;
        }
      }
    }

    const gen = ++requestGenRef.current;
    const historyForApi = history.slice(-MAX_MASCOT_HISTORY_ITEMS);
    const editorState = view === 'editor' ? readLiveEditorMascotState() : null;
    const requestEditorContextKey = view === 'editor' && settings.shareEditorContext ? readEditorMascotContextKey() : null;

    entrySeqRef.current += 1;
    const userEntry: MascotChatEntry = {
      id: entrySeqRef.current,
      role: 'user',
      text,
      createdAt: sentAt,
    };
    setTranscript((prev) => appendTranscriptEntry(prev, userEntry));

    const visitContext = {
      absenceDays: absenceDaysRef.current,
      localHour: new Date().getHours(),
    };
    const desktopContext = {
      appVersion: desktopBootstrap?.version ?? null,
      hasSongsFolder: Boolean(desktopSettings.localSongsFolder),
      hasSkinsFolder: Boolean(desktopSettings.localSkinsFolder),
      cachedSoundCount,
      activeSkinName: loadActiveLocalSkinRef()?.name ?? null,
      online: desktopAuth.online,
    };

    setDraft('');
    setSending(true);
    setStageLabel('正在思考…');
    setMood('normal');
    if (!drawerOpenRef.current) {
      showBubble('思考中…', 'loading');
    }

    abortRef.current?.abort();
    const ctrl = new AbortController();
    abortRef.current = ctrl;

    let currentDiffNameForFallback = editorState?.difficultyVersion ?? '';
    try {
      const mapset =
        view === 'editor' && settings.shareEditorContext
          ? await readEditorMapsetSnapshotForMascot(text)
          : null;
      if (gen !== requestGenRef.current) return;

      const currentDiffName = mapset?.currentDifficulty || editorState?.difficultyVersion || '';
      currentDiffNameForFallback = currentDiffName;
      const switchedFrom =
        lastChattedBeatmapKeyRef.current &&
        editorState?.beatmapKey &&
        lastChattedBeatmapKeyRef.current !== editorState.beatmapKey
          ? lastChattedDiffVersionRef.current || '上一个难度'
          : '';
      const rawSummary =
        editorState && editorState.issues.length > 0
          ? editorState.issues.map((item) => item.summary).join('；')
          : '目前未检测到绿线重叠、超屏物件或叠图等明显异常。';
      const prefixedSummary = currentDiffName
        ? `${switchedFrom ? `（已从「${switchedFrom}」切到「${currentDiffName}」，请只看当前难度）` : ''}当前难度「${currentDiffName}」自检结果：${rawSummary}`
        : rawSummary;

      const editorContext =
        settings.shareEditorContext && ((editorState && editorState.active) || mapset)
          ? {
              issueCount: editorState?.issues.length ?? 0,
              summary: prefixedSummary,
              ...(currentDiffName ? { currentDifficulty: currentDiffName } : {}),
              ...(switchedFrom ? { switchedFromDifficulty: switchedFrom } : {}),
              ...(mapset ? { mapset } : {}),
            }
          : undefined;

      if (view === 'editor' && editorState?.beatmapKey) {
        lastChattedBeatmapKeyRef.current = editorState.beatmapKey;
        lastChattedDiffVersionRef.current = currentDiffName;
      }

      // 1. 桌面端原生专属命令优先本机秒回
      const nativeOutcome = await tryHandleDesktopNativeCommand(text, {
        currentUserId: user?.id ?? null,
        currentView: view,
        songsFolder: desktopSettings.localSongsFolder,
        skinsFolder: desktopSettings.localSkinsFolder,
      });
      if (gen !== requestGenRef.current) return;

      if (nativeOutcome.handledLocally) {
        const reply = nativeOutcome.reply ?? '弄好了。';
        const nextMood = nativeOutcome.mood ?? 'normal';
        setMood(nextMood);
        setHistory((prev) =>
          [...prev, { role: 'user' as const, content: text }, { role: 'assistant' as const, content: reply }].slice(
            -MAX_MASCOT_HISTORY_ITEMS,
          ),
        );
        entrySeqRef.current += 1;
        setTranscript((prev) =>
          appendTranscriptEntry(prev, {
            id: entrySeqRef.current,
            role: 'assistant',
            text: reply,
            createdAt: Date.now(),
            mood: nextMood,
            sweat: nativeOutcome.sweat,
            sounds: nativeOutcome.sounds,
            localBeatmaps: nativeOutcome.localBeatmaps,
            localSkins: nativeOutcome.localSkins,
            quickActions: nativeOutcome.quickActions,
          }),
        );
        if (!drawerOpenRef.current) {
          showBubble(reply, 'reply', {
            sweat: nativeOutcome.sweat,
            sounds: nativeOutcome.sounds,
            localBeatmaps: nativeOutcome.localBeatmaps,
            localSkins: nativeOutcome.localSkins,
            quickActions: nativeOutcome.quickActions,
          });
        }
        return;
      }

      // 2. 云端 DeepSeek（支持 SSE 阶段进度，旧后端自动 JSON 降级）
      const res = await mascotChatApi(
        {
          message: text,
          history: historyForApi,
          currentView: view,
          editorContext,
          visitContext,
          platform: 'desktop',
          desktopContext,
        },
        ctrl.signal,
        {
          onStage: (ev) => {
            if (gen !== requestGenRef.current) return;
            setStageLabel(ev.label);
            if (!drawerOpenRef.current) {
              setBubble((cur) => (cur && cur.kind === 'loading' ? { ...cur, text: ev.label, pages: [ev.label] } : cur));
            }
          },
        },
      );
      if (gen !== requestGenRef.current) return;

      let sounds = res.sounds;
      if ((!sounds || sounds.length === 0) && isExplicitSoundSearchMessage(text)) {
        const localHits = searchDesktopLocalSounds(text, user?.id ?? null, 6);
        if (localHits.length > 0) sounds = localHits;
      }

      let editPreview: MascotEditPreview | null = null;
      const mapChanged = Boolean(
        res.editProposal &&
          view === 'editor' &&
          (!settings.shareEditorContext || readEditorMascotContextKey() !== requestEditorContextKey),
      );
      if (res.editProposal && view === 'editor' && !mapChanged) {
        editPreview = await previewEditorMascotEdit(res.editProposal);
        if (gen !== requestGenRef.current) return;
      }
      if (mapChanged) {
        res.reply += '\n谱面已变化，请重新提出修改请求。';
        res.editProposal = undefined;
      }

      setMood(res.mood);
      setHistory((prev) =>
        [
          ...prev,
          { role: 'user' as const, content: text },
          { role: 'assistant' as const, content: res.reply },
        ].slice(-MAX_MASCOT_HISTORY_ITEMS),
      );

      let jumpTargets: MascotBubbleJumpTarget[] | undefined;
      if (view === 'editor' && editorState?.active) {
        const seenMs = new Set<number>();
        const targets: MascotBubbleJumpTarget[] = [];
        const addTime = (timeMs: number, fallbackObjectId?: string) => {
          if (seenMs.has(timeMs) || targets.length >= 4) return;
          seenMs.add(timeMs);
          const matchedIssue = editorState.issues.find((item) => Math.abs(item.firstTimeMs - timeMs) <= 2);
          targets.push({
            timeMs,
            objectId: fallbackObjectId ?? matchedIssue?.firstObjectId,
            label: `跳到 ${formatEditorTimestamp(timeMs)}`,
          });
        };

        for (const hit of extractMascotTimestamps(res.reply)) {
          addTime(hit.timeMs);
        }
        if (targets.length === 0 && /(?:跳|定位|在哪|问题|检查|重叠|超屏|绿线|红线|snap|脱拍|对齐|节拍)/i.test(text)) {
          for (const hit of extractMascotTimestamps(text)) {
            addTime(hit.timeMs);
          }
          for (const issue of editorState.issues) {
            addTime(issue.firstTimeMs, issue.firstObjectId);
          }
        }
        if (targets.length > 0) {
          jumpTargets = targets;
          if (/(?:跳到|跳转|跳过去|定位到|带我去|跳一下)/.test(text)) {
            jumpEditorToMascotIssue(targets[0].timeMs, targets[0].objectId);
          }
        }
      }

      entrySeqRef.current += 1;
      setTranscript((prev) =>
        appendTranscriptEntry(prev, {
          id: entrySeqRef.current,
          role: 'assistant',
          text: res.reply,
          createdAt: Date.now(),
          mood: res.mood,
          sounds,
          jumpTargets,
          clarification: res.clarification,
          editProposal: res.editProposal,
          editPreview,
          editStatus: res.editProposal ? 'pending' : undefined,
        }),
      );

      if (!drawerOpenRef.current) {
        showBubble(res.reply, 'reply', {
          sounds,
          jumpTargets,
          clarification: res.clarification,
          editProposal: res.editProposal,
          editPreview,
        });
      }
    } catch (err: unknown) {
      if (gen !== requestGenRef.current) return;
      if (err instanceof Error && err.name === 'AbortError') return;
      const status =
        typeof err === 'object' && err !== null && 'status' in err ? Number((err as { status: unknown }).status) : 0;
      if (status === 429) {
        const msg = err instanceof Error ? err.message : '问得太快了，等会再试。';
        setMood('speechless');
        if (!drawerOpenRef.current) showBubble(msg, 'error', { sweat: true });
        else toast.error(msg);
        return;
      }

      if (view === 'editor' && /(?:snap|脱拍|没对齐|对齐.*时间轴|节拍线)/i.test(text)) {
        await runLocalSnapCheck(text);
        return;
      }

      const fallback = await runDesktopOfflineFallback(text, {
        currentUserId: user?.id ?? null,
        currentView: view,
        songsFolder: desktopSettings.localSongsFolder,
        editorIssues: editorState?.issues ?? [],
        currentDifficulty: currentDiffNameForFallback || undefined,
      });
      if (gen !== requestGenRef.current) return;

      const reply = fallback.reply ?? '现在连不上云端，待会再试吧。';
      setMood(fallback.mood ?? 'speechless');
      entrySeqRef.current += 1;
      setTranscript((prev) =>
        appendTranscriptEntry(prev, {
          id: entrySeqRef.current,
          role: 'assistant',
          text: reply,
          createdAt: Date.now(),
          mood: fallback.mood ?? 'speechless',
          sweat: fallback.sweat,
          sounds: fallback.sounds,
          localBeatmaps: fallback.localBeatmaps,
          quickActions: fallback.quickActions,
        }),
      );
      if (!drawerOpenRef.current) {
        showBubble(reply, 'reply', {
          sweat: fallback.sweat,
          sounds: fallback.sounds,
          localBeatmaps: fallback.localBeatmaps,
          quickActions: fallback.quickActions,
        });
      }
    } finally {
      if (gen === requestGenRef.current) {
        setSending(false);
        setStageLabel('');
        window.setTimeout(() => inputRef.current?.focus(), 0);
      }
    }
  };

  const handleSend = (e: FormEvent) => {
    e.preventDefault();
    void sendMessageText(draft, Math.round(performance.timeOrigin + e.timeStamp));
  };

  const handleConfirmEdit = async (targetId: number, proposal: MascotEditProposal) => {
    setBubble((cur) => (cur && cur.id === targetId ? { ...cur, editStatus: 'applying' } : cur));
    setTranscript((prev) => prev.map((e) => (e.id === targetId ? { ...e, editStatus: 'applying' } : e)));

    const res = await applyEditorMascotEdit(proposal);
    if (!res.ok) {
      toast.error(res.error);
      setBubble((cur) => (cur && cur.id === targetId ? { ...cur, editStatus: 'pending' } : cur));
      setTranscript((prev) => prev.map((e) => (e.id === targetId ? { ...e, editStatus: 'pending' } : e)));
      return;
    }

    const savedKey = readEditorProjectSaveKey() ?? '';
    setMood('happy');
    toast.success('已应用十云的修改');
    setBubble((cur) =>
      cur && cur.id === targetId
        ? {
            ...cur,
            editStatus: 'applied',
            rollbackToken: res.rollbackToken,
            editApplySummary: res.summary,
            editSaved: false,
            appliedProjectKey: savedKey,
          }
        : cur,
    );
    setTranscript((prev) =>
      prev.map((e) =>
        e.id === targetId
          ? {
              ...e,
              editStatus: 'applied',
              rollbackToken: res.rollbackToken,
              editApplySummary: res.summary,
              editSaved: false,
              appliedProjectKey: savedKey,
            }
          : e,
      ),
    );
  };

  const handleCancelEdit = (targetId: number) => {
    clearEditorMascotGeometryPreview();
    setMood('normal');
    setTranscript((prev) => prev.map((e) => (e.id === targetId ? { ...e, editProposal: undefined } : e)));
    if (!drawerOpenRef.current) {
      showBubble('好 这次先不动它', 'preset');
    }
  };

  const handleSwitchObjectsAndPreview = async (targetId: number, proposal: MascotEditProposal) => {
    const ok = switchEditorToObjectsModeFromMascot();
    if (!ok) {
      toast.info('当前处于只读模式，无法切换物件编辑模式');
      return;
    }
    const nextPreview = await previewEditorMascotEdit(proposal);
    setBubble((cur) => (cur && cur.id === targetId ? { ...cur, editPreview: nextPreview } : cur));
    setTranscript((prev) => prev.map((e) => (e.id === targetId ? { ...e, editPreview: nextPreview } : e)));
  };

  const handleRollbackEdit = async (targetId: number, token: MascotEditRollbackToken) => {
    const res = await rollbackEditorMascotEdit(token);
    if (res.ok) {
      toast.success(res.message);
      setMood('normal');
      setBubble((cur) =>
        cur && cur.id === targetId
          ? { ...cur, editStatus: 'rolled_back', editApplySummary: res.message, rollbackToken: undefined }
          : cur,
      );
      setTranscript((prev) =>
        prev.map((e) =>
          e.id === targetId
            ? { ...e, editStatus: 'rolled_back', editApplySummary: res.message, rollbackToken: undefined }
            : e,
        ),
      );
    } else {
      toast.error(res.message);
    }
  };

  const handleSaveAfterEdit = async (targetId: number, expectedProjectKey?: string) => {
    const ok = await triggerEditorSaveFromMascot(expectedProjectKey);
    if (ok) {
      setBubble((cur) => (cur && cur.id === targetId ? { ...cur, editSaved: true } : cur));
      setTranscript((prev) => prev.map((e) => (e.id === targetId ? { ...e, editSaved: true } : e)));
    }
  };

  const visibleJumpTargets = useMemo<MascotBubbleJumpTarget[]>(() => {
    if (view !== 'editor' || !bubble?.jumpTargets || bubble.jumpTargets.length === 0) return [];
    if (!isMultiPage) return bubble.jumpTargets;

    const pageHits = extractMascotTimestamps(activePageText);
    if (pageHits.length > 0) {
      const seen = new Set<number>();
      const scoped: MascotBubbleJumpTarget[] = [];
      for (const hit of pageHits) {
        if (seen.has(hit.timeMs) || scoped.length >= 4) continue;
        seen.add(hit.timeMs);
        const matched = bubble.jumpTargets.find((t) => Math.abs(t.timeMs - hit.timeMs) <= 2);
        scoped.push({
          timeMs: hit.timeMs,
          objectId: matched?.objectId,
          label: matched?.label ?? `跳到 ${formatEditorTimestamp(hit.timeMs)}`,
        });
      }
      return scoped;
    }

    const anyReplyTimestamps = extractMascotTimestamps(pages.join('\n')).length > 0;
    if (!anyReplyTimestamps && safePageIndex === pages.length - 1) {
      return bubble.jumpTargets;
    }
    return [];
  }, [view, bubble, isMultiPage, activePageText, pages, safePageIndex]);

  const showInteractiveCards = true;
  const hasEditCards = showInteractiveCards && Boolean(bubble?.clarification || bubble?.editProposal);
  const hasCards =
    hasEditCards ||
    (showInteractiveCards &&
      ((bubble?.sounds?.length ?? 0) > 0 ||
        (bubble?.localBeatmaps?.length ?? 0) > 0 ||
        (bubble?.localSkins?.length ?? 0) > 0));
  const desiredBubbleWidth = hasEditCards ? 332 : hasCards ? 316 : 284;
  const bubblePlacement = computeBubblePlacement(pos, spriteSize, viewport, desiredBubbleWidth);
  const inputPlacement = computeInputBarPlacement(pos, spriteSize, viewport, MASCOT_INPUT_BAR_SIZE);
  const settingsPlacement = computeSettingsPanelPlacement(pos, spriteSize, viewport, MASCOT_SETTINGS_PANEL_SIZE);
  const drawerPlacement = computeDrawerPlacement(pos, spriteSize, viewport, MASCOT_DRAWER_SIZE);
  const scalePercent = Math.round(effectiveScale * 100);
  const quickChatOnRight = pos.x + spriteSize.width * 0.2 - 38 < 8;
  const showQuickChatBtn = mascotHover && !isDragging && !menuPos && !settingsOpen;

  const quickChips = useMemo(
    () => getMascotQuickChips(view, 'desktop', { hasSongsFolder: Boolean(desktopSettings.localSongsFolder) }),
    [view, desktopSettings.localSongsFolder],
  );

  const handleRunChip = (chip: MascotQuickChip) => {
    if (chip.kind === 'snap-check') {
      void runLocalSnapCheck(undefined, { appendUserMessage: chip.label });
      return;
    }
    if (chip.kind === 'open-help') {
      openHelpForCurrentPage();
      return;
    }
    if (chip.kind === 'desktop-action' && chip.desktopAction) {
      void runDesktopQuickAction(chip.desktopAction, {
        songsFolder: desktopSettings.localSongsFolder,
        skinsFolder: desktopSettings.localSkinsFolder,
      });
      return;
    }
    if (chip.kind === 'send' && chip.prompt) {
      void sendMessageText(chip.prompt, Date.now());
    }
  };

  return (
    <>
      {collapsed ? (
        <button
          type="button"
          className="hsb-mascot-restore-pill"
          onClick={() => setUserCollapsed(false)}
          title="呼出看板娘「十云」 (Alt+/)"
        >
          <Sparkles size={14} />
          <span>十云</span>
        </button>
      ) : (
        <>
          {bubble !== null && !drawerOpen && (
            <div
              ref={bubbleElRef}
              className={`hsb-mascot-bubble osu-scroll${bubble.kind === 'error' ? ' is-error' : ''}${hasCards ? ' has-sounds' : ''}${hasEditCards ? ' has-edit-card' : ''}${isMultiPage ? ' is-paginated' : ''}`}
              style={{
                left: `${bubblePlacement.left}px`,
                width: `${bubblePlacement.width}px`,
                maxHeight: `${bubblePlacement.maxHeight}px`,
                ...(bubblePlacement.place === 'top'
                  ? { bottom: `${bubblePlacement.bottom}px` }
                  : { top: `${bubblePlacement.top}px` }),
              }}
              tabIndex={isMultiPage ? 0 : undefined}
              onKeyDown={
                isMultiPage
                  ? (e) => {
                      if (e.key === 'ArrowLeft') {
                        e.preventDefault();
                        e.stopPropagation();
                        goToPage(safePageIndex - 1);
                      } else if (e.key === 'ArrowRight') {
                        e.preventDefault();
                        e.stopPropagation();
                        goToPage(safePageIndex + 1);
                      }
                    }
                  : undefined
              }
              onMouseEnter={() => setBubbleHover(true)}
              onMouseLeave={() => setBubbleHover(false)}
              role="status"
              aria-live="polite"
            >
              <div className="hsb-mascot-bubble-header">
                <span className="hsb-mascot-bubble-title">
                  <span>十云</span>
                  {isMultiPage && (
                    <span className="hsb-mascot-page-badge" title="点击十云看下一段">
                      {safePageIndex + 1}/{pages.length}
                    </span>
                  )}
                </span>
                <div className="hsb-mascot-bubble-tools">
                  {bubble.quietNoticeKey && (
                    <button
                      type="button"
                      className="hsb-mascot-edit-cancel-link"
                      title="本次不再提醒此项"
                      onClick={() => {
                        dismissedQuietKeysRef.current.add(bubble.quietNoticeKey!);
                        setBubble(null);
                      }}
                    >
                      本次忽略
                    </button>
                  )}
                  {bubble.kind !== 'loading' && (
                    <button
                      type="button"
                      className={`hsb-mascot-icon-btn${bubble.pinned ? ' is-pinned' : ''}`}
                      style={{ width: 18, height: 18 }}
                      title={bubble.pinned ? '取消钉住' : '钉住气泡（不自动消失）'}
                      aria-label={bubble.pinned ? '取消钉住' : '钉住气泡'}
                      onClick={() =>
                        setBubble((cur) => (cur && cur.id === bubble.id ? { ...cur, pinned: !cur.pinned } : cur))
                      }
                    >
                      {bubble.pinned ? <PinOff size={11} /> : <Pin size={11} />}
                    </button>
                  )}
                  <button
                    type="button"
                    className="hsb-mascot-icon-btn"
                    style={{ width: 18, height: 18 }}
                    title="展开对话抽屉 (Alt+/)"
                    aria-label="展开对话抽屉"
                    onClick={() => {
                      setInputOpen(false);
                      setDrawerOpen(true);
                    }}
                  >
                    <PanelTopOpen size={11} />
                  </button>
                  <button
                    type="button"
                    className="hsb-mascot-icon-btn"
                    style={{ width: 18, height: 18 }}
                    aria-label="收起气泡"
                    onClick={() => {
                      requestGenRef.current += 1;
                      abortRef.current?.abort();
                      clearEditorMascotGeometryPreview();
                      stopBubbleAudio();
                      setDraggingSound(false);
                      setBubble(null);
                    }}
                  >
                    <X size={12} />
                  </button>
                </div>
              </div>

              {bubble.kind === 'loading' ? (
                <div className="hsb-mascot-loading-row">
                  <div className="hsb-mascot-bubble-loading">{bubble.text}</div>
                  <button
                    type="button"
                    className="hsb-mascot-stop-inline"
                    onClick={stopCurrentGeneration}
                  >
                    <Square size={9} fill="currentColor" />
                    <span>停止</span>
                  </button>
                </div>
              ) : bubble.kind === 'reply' ? (
                <div
                  className={`hsb-mascot-bubble-body${speaking ? ' is-typing' : ''}`}
                  title={speaking ? '点击立即显示本页全部内容' : undefined}
                  onClick={speaking ? finishCurrentPageReveal : undefined}
                >
                  <MascotRichText
                    text={revealedText || '…'}
                    enableTimestamps={view === 'editor'}
                    onJumpTime={(timeMs) => {
                      const matched = bubble.jumpTargets?.find((t) => Math.abs(t.timeMs - timeMs) <= 2);
                      jumpEditorToMascotIssue(timeMs, matched?.objectId);
                    }}
                  />
                </div>
              ) : (
                <div
                  className={`hsb-mascot-bubble-body${speaking ? ' is-typing' : ''}`}
                  title={speaking ? '点击立即显示本页全部内容' : undefined}
                  onClick={speaking ? finishCurrentPageReveal : undefined}
                >
                  {revealedText || '…'}
                </div>
              )}

              {showInteractiveCards && (
                <MascotRichCards
                  entryId={bubble.id}
                  isEditor={view === 'editor'}
                  sending={sending}
                  playingSoundKey={playingSoundKey}
                  selectedClarifyIds={selectedClarifyIds}
                  onToggleClarifyId={(id) =>
                    setSelectedClarifyIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]))
                  }
                  onSendClarifyReply={(replyText) => void sendMessageText(replyText, Date.now())}
                  onCancelClarify={() => setBubble(null)}
                  onFocusCustomInput={() => {
                    setInputOpen(true);
                    window.setTimeout(() => inputRef.current?.focus(), 0);
                  }}
                  clarification={bubble.clarification}
                  editProposal={bubble.editProposal}
                  editPreview={bubble.editPreview}
                  editStatus={bubble.editStatus}
                  rollbackToken={bubble.rollbackToken}
                  editApplySummary={bubble.editApplySummary}
                  editSaved={bubble.editSaved}
                  appliedProjectKey={bubble.appliedProjectKey}
                  onConfirmEdit={(id, proposal) => void handleConfirmEdit(id, proposal)}
                  onCancelEdit={handleCancelEdit}
                  onSwitchObjectsAndPreview={(id, proposal) => void handleSwitchObjectsAndPreview(id, proposal)}
                  onRollbackEdit={(id, token) => void handleRollbackEdit(id, token)}
                  onSaveAfterEdit={(id, key) => void handleSaveAfterEdit(id, key)}
                  sounds={bubble.sounds}
                  onTogglePlaySound={togglePlayBubbleSound}
                  onSoundDragStart={() => setDraggingSound(true)}
                  onSoundDragEnd={() => setDraggingSound(false)}
                  onAddSampleToEditor={openEditorAddSampleFromMascot}
                  localBeatmaps={bubble.localBeatmaps}
                  onOpenLocalBeatmap={(bm) => void openLocalBeatmapCardInEditor(bm as MascotLocalBeatmapCard)}
                  localSkins={bubble.localSkins}
                  onApplyLocalSkin={(sk) => void applyLocalSkinCard(sk as MascotLocalSkinCard)}
                  quickActions={bubble.quickActions}
                  onRunQuickAction={(kind) =>
                    void runDesktopQuickAction(kind, {
                      songsFolder: desktopSettings.localSongsFolder,
                      skinsFolder: desktopSettings.localSkinsFolder,
                    })
                  }
                  jumpTargets={visibleJumpTargets}
                  onJumpIssue={jumpEditorToMascotIssue}
                />
              )}
            </div>
          )}

          {drawerOpen && (
            <MascotChatDrawer
              placement={drawerPlacement}
              isEditor={view === 'editor'}
              shareEditorContext={settings.shareEditorContext}
              onToggleShareEditorContext={() =>
                setSettings((s) => ({ ...s, shareEditorContext: !s.shareEditorContext }))
              }
              entries={transcript}
              sending={sending}
              stageLabel={stageLabel}
              draft={draft}
              onDraftChange={setDraft}
              onSend={(t) => void sendMessageText(t, Date.now())}
              onStop={stopCurrentGeneration}
              onClearHistory={clearAllMemory}
              onCollapseToBubble={() => setDrawerOpen(false)}
              onClose={() => setDrawerOpen(false)}
              quickChips={quickChips}
              onRunChip={handleRunChip}
              playingSoundKey={playingSoundKey}
              selectedClarifyIds={selectedClarifyIds}
              onToggleClarifyId={(id) =>
                setSelectedClarifyIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]))
              }
              onConfirmEdit={(id, proposal) => void handleConfirmEdit(id, proposal)}
              onCancelEdit={handleCancelEdit}
              onSwitchObjectsAndPreview={(id, proposal) => void handleSwitchObjectsAndPreview(id, proposal)}
              onRollbackEdit={(id, token) => void handleRollbackEdit(id, token)}
              onSaveAfterEdit={(id, key) => void handleSaveAfterEdit(id, key)}
              onTogglePlaySound={togglePlayBubbleSound}
              onAddSampleToEditor={openEditorAddSampleFromMascot}
              onOpenLocalBeatmap={(bm) => void openLocalBeatmapCardInEditor(bm as MascotLocalBeatmapCard)}
              onApplyLocalSkin={(sk) => void applyLocalSkinCard(sk as MascotLocalSkinCard)}
              onRunQuickAction={(kind) =>
                void runDesktopQuickAction(kind, {
                  songsFolder: desktopSettings.localSongsFolder,
                  skinsFolder: desktopSettings.localSkinsFolder,
                })
              }
              onJumpIssue={jumpEditorToMascotIssue}
            />
          )}

          {inputOpen && !drawerOpen && (
            <form
              ref={inputBarRef}
              className="hsb-mascot-input-bar"
              style={{ left: `${inputPlacement.left}px`, top: `${inputPlacement.top}px` }}
              onMouseEnter={() => {
                inputHoverRef.current = true;
              }}
              onMouseLeave={() => {
                inputHoverRef.current = false;
              }}
              onSubmit={handleSend}
              aria-label="向看板娘「十云」输入对话"
            >
              <input
                ref={inputRef}
                type="text"
                className="hsb-mascot-input"
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') {
                    e.preventDefault();
                    setInputOpen(false);
                  }
                }}
                placeholder="问「十云」点什么…（Alt+/ 展开抽屉）"
                maxLength={500}
                disabled={sending}
              />
              {sending ? (
                <button
                  type="button"
                  className="hsb-mascot-stop-btn"
                  title="停止生成"
                  aria-label="停止生成"
                  onClick={stopCurrentGeneration}
                >
                  <Square size={11} fill="currentColor" />
                </button>
              ) : (
                <button
                  type="submit"
                  className="hsb-mascot-send"
                  disabled={!draft.trim()}
                  aria-label="发送消息"
                >
                  <Send size={14} />
                </button>
              )}
              <button
                type="button"
                className="hsb-mascot-icon-btn"
                title="收起输入框"
                aria-label="收起输入框"
                onClick={() => setInputOpen(false)}
              >
                <X size={14} />
              </button>
            </form>
          )}

          {settingsOpen && (
            <div
              ref={settingsRefEl}
              className="hsb-mascot-settings"
              style={{ left: `${settingsPlacement.left}px`, top: `${settingsPlacement.top}px` }}
              role="dialog"
              aria-label="十云设置"
            >
              <div className="hsb-mascot-settings-head">
                <span>十云设置</span>
                <button
                  type="button"
                  className="hsb-mascot-icon-btn"
                  aria-label="关闭设置"
                  onClick={() => setSettingsOpen(false)}
                >
                  <X size={14} />
                </button>
              </div>

              <div className="hsb-mascot-setting-block">
                <div className="hsb-mascot-setting-row">
                  <span>人物大小</span>
                  <div className="hsb-mascot-setting-meta">
                    <span>
                      {scalePercent}%{settings.scale === null ? ' (默认)' : ''}
                    </span>
                    {settings.scale !== null && (
                      <button
                        type="button"
                        className="hsb-mascot-mini-btn"
                        onClick={() => setSettings((s) => ({ ...s, scale: null }))}
                      >
                        恢复默认
                      </button>
                    )}
                  </div>
                </div>
                <HsbSlider
                  size="compact"
                  min={60}
                  max={150}
                  step={2}
                  value={scalePercent}
                  aria-label="调整十云大小"
                  className="hsb-mascot-slider"
                  onChange={(e) => {
                    const nextScale = clampMascotScale(Number(e.target.value) / 100);
                    setSettings((s) => ({ ...s, scale: nextScale }));
                  }}
                />
              </div>

              <div className="hsb-mascot-setting-block">
                <label className="hsb-mascot-toggle-row">
                  <span>登录与深夜问候</span>
                  <input
                    type="checkbox"
                    checked={settings.greetOnVisit}
                    onChange={(e) => setSettings((s) => ({ ...s, greetOnVisit: e.target.checked }))}
                  />
                </label>
                <label className="hsb-mascot-toggle-row">
                  <span>作图检查提醒</span>
                  <input
                    type="checkbox"
                    checked={settings.editorChecks}
                    onChange={(e) => setSettings((s) => ({ ...s, editorChecks: e.target.checked }))}
                  />
                </label>
                <label className="hsb-mascot-toggle-row">
                  <span>选音效随机吐槽</span>
                  <input
                    type="checkbox"
                    checked={settings.soundBanter}
                    onChange={(e) => setSettings((s) => ({ ...s, soundBanter: e.target.checked }))}
                  />
                </label>
                <label className="hsb-mascot-toggle-row">
                  <span>对话附带当前谱面信息</span>
                  <input
                    type="checkbox"
                    checked={settings.shareEditorContext}
                    onChange={(e) => setSettings((s) => ({ ...s, shareEditorContext: e.target.checked }))}
                  />
                </label>
              </div>

              <div className="hsb-mascot-setting-block">
                <div className="hsb-mascot-setting-row">
                  <span>主动搭话频率</span>
                </div>
                <div className="hsb-mascot-seg">
                  {(
                    [
                      ['quiet', '安静'],
                      ['normal', '适中'],
                      ['chatty', '话多'],
                    ] as [MascotChatterLevel, string][]
                  ).map(([level, label]) => (
                    <button
                      key={level}
                      type="button"
                      className={`hsb-mascot-seg-btn${settings.chatterLevel === level ? ' is-active' : ''}`}
                      onClick={() => setSettings((s) => ({ ...s, chatterLevel: level }))}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          )}

          {menuPos && (
            <div
              ref={menuRef}
              className="hsb-mascot-menu"
              role="menu"
              aria-label="看板娘「十云」菜单"
            >
              <button type="button" className="hsb-mascot-menu-item" role="menuitem" onClick={toggleInputBar}>
                <MessageSquare size={14} />
                <span>{inputOpen ? '收起输入框' : '和「十云」对话'}</span>
              </button>
              <button type="button" className="hsb-mascot-menu-item" role="menuitem" onClick={toggleDrawer}>
                <MessagesSquare size={14} />
                <span>{drawerOpen ? '收起对话记录' : '打开对话记录 (Alt+/)'}</span>
              </button>
              <button
                type="button"
                className="hsb-mascot-menu-item"
                role="menuitem"
                onClick={() => {
                  setMenuPos(null);
                  setSettingsOpen(true);
                }}
              >
                <SlidersHorizontal size={14} />
                <span>十云设置</span>
              </button>
              <button type="button" className="hsb-mascot-menu-item" role="menuitem" onClick={openHelpForCurrentPage}>
                <CircleHelp size={14} />
                <span>查看本页帮助</span>
              </button>
              <div className="hsb-mascot-menu-sep" />
              <button type="button" className="hsb-mascot-menu-item" role="menuitem" onClick={resetPosition}>
                <Sparkles size={14} />
                <span>复位到右下角</span>
              </button>
              <button
                type="button"
                className="hsb-mascot-menu-item"
                role="menuitem"
                onClick={() => {
                  requestGenRef.current += 1;
                  abortRef.current?.abort();
                  clearEditorMascotGeometryPreview();
                  setSending(false);
                  setMenuPos(null);
                  setSettingsOpen(false);
                  setInputOpen(false);
                  setDrawerOpen(false);
                  stopBubbleAudio();
                  setDraggingSound(false);
                  pendingFollowUpRef.current = null;
                  setBubble(null);
                  setUserCollapsed(true);
                }}
              >
                <EyeOff size={14} />
                <span>暂时收起</span>
              </button>
            </div>
          )}

          <div
            ref={stageRef}
            className={`hsb-mascot-stage${isDragging ? ' is-dragging' : ''}${isDodging ? ' is-dodging' : ''}${mascotHover ? ' is-hovered' : ''}`}
            style={{
              left: `${pos.x}px`,
              top: `${pos.y}px`,
              width: `${spriteSize.width}px`,
              height: `${spriteSize.height}px`,
            }}
          >
            <MascotSprite
              speaking={speaking}
              mood={mood}
              blinking={effectiveBlinking}
              loading={bubble?.kind === 'loading' || sending}
              holdExpression={bubble !== null}
              showSweat={Boolean(bubble?.sweat)}
              dragging={isDragging}
              liftedGlance={
                isDragging &&
                !collapsed &&
                !speaking &&
                !(bubble !== null && (mood === 'shy' || mood === 'speechless')) &&
                liftedGlance
              }
            />
            <button
              type="button"
              className={`hsb-mascot-actor-hit${isDragging ? ' is-dragging' : ''}`}
              onPointerEnter={handleMascotPointerEnter}
              onPointerLeave={handleMascotPointerLeave}
              onPointerDown={handlePointerDown}
              onPointerMove={handlePointerMove}
              onPointerUp={finishDrag}
              onPointerCancel={finishDrag}
              onClick={handleMascotClick}
              onContextMenu={handleContextMenu}
              title="左键：随机搭话 / 拖动位置 · 右键：菜单 · Alt+/：对话面板"
              aria-label="看板娘 十云（左键说话或拖动位置，右键打开菜单）"
            />
            {pendingQuietNotices.length > 0 && (
              <button
                type="button"
                className="hsb-mascot-quiet-badge"
                title={`有 ${pendingQuietNotices.length} 条待看提醒，点击查看`}
                aria-label={`有 ${pendingQuietNotices.length} 条待看提醒`}
                onClick={(e) => {
                  e.stopPropagation();
                  const latest = pendingQuietNotices[pendingQuietNotices.length - 1];
                  setPendingQuietNotices((prev) => prev.slice(0, -1));
                  if (latest) {
                    setMood(latest.mood);
                    showBubble(latest.text, 'proactive', {
                      sweat: latest.sweat,
                      quietNoticeKey: latest.key,
                      jumpTargets: latest.jumpTargets,
                      editProposal: latest.editProposal,
                      editPreview: latest.editPreview,
                    });
                  }
                }}
              >
                {pendingQuietNotices.length}
              </button>
            )}
            <button
              ref={quickChatBtnRef}
              type="button"
              className={`hsb-mascot-quick-chat${showQuickChatBtn ? ' is-visible' : ''}${quickChatOnRight ? ' is-right' : ''}${inputOpen ? ' is-active' : ''}`}
              tabIndex={showQuickChatBtn ? 0 : -1}
              aria-hidden={!showQuickChatBtn}
              title={inputOpen ? '收起输入框' : '和「十云」对话'}
              aria-label={inputOpen ? '收起输入框' : '打开十云输入框'}
              onPointerEnter={handleMascotPointerEnter}
              onPointerLeave={handleMascotPointerLeave}
              onClick={(e) => {
                e.stopPropagation();
                toggleInputBar();
              }}
            >
              <MessageSquare size={14} />
            </button>
            <button
              ref={quickDrawerBtnRef}
              type="button"
              className={`hsb-mascot-quick-drawer${showQuickChatBtn ? ' is-visible' : ''}${quickChatOnRight ? ' is-right' : ''}${drawerOpen ? ' is-active' : ''}`}
              tabIndex={showQuickChatBtn ? 0 : -1}
              aria-hidden={!showQuickChatBtn}
              title={drawerOpen ? '收起对话面板 (Alt+/)' : '打开对话记录面板 (Alt+/)'}
              aria-label={drawerOpen ? '收起对话面板' : '打开对话记录面板'}
              onPointerEnter={handleMascotPointerEnter}
              onPointerLeave={handleMascotPointerLeave}
              onClick={(e) => {
                e.stopPropagation();
                toggleDrawer();
              }}
            >
              <MessagesSquare size={14} />
            </button>
            <button
              ref={quickCollapseBtnRef}
              type="button"
              className={`hsb-mascot-quick-collapse${showQuickChatBtn ? ' is-visible' : ''}${quickChatOnRight ? ' is-right' : ''}`}
              tabIndex={showQuickChatBtn ? 0 : -1}
              aria-hidden={!showQuickChatBtn}
              title="暂时收起十云"
              aria-label="暂时收起十云"
              onPointerEnter={handleMascotPointerEnter}
              onPointerLeave={handleMascotPointerLeave}
              onClick={(e) => {
                e.stopPropagation();
                setMenuPos(null);
                setSettingsOpen(false);
                setInputOpen(false);
                setDrawerOpen(false);
                stopBubbleAudio();
                setDraggingSound(false);
                pendingFollowUpRef.current = null;
                setBubble(null);
                setUserCollapsed(true);
              }}
            >
              <EyeOff size={14} />
            </button>
          </div>
        </>
      )}
    </>
  );
}

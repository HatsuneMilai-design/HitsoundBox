import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import {
  CircleHelp,
  EyeOff,
  MessagesSquare,
  PanelTopOpen,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  Wrench,
  X,
} from 'lucide-react';
import { toast } from 'sonner';
import type { MascotEditProposal, MascotEditRollbackToken } from '../../editor/beatmap/mascotEditTypes';
import { formatEditorTimestamp } from '../../lib/formatEditorTimestamp';
import { HsbCheckbox, HsbSlider, SegmentedControl } from '../ui';
import { MascotChatDrawer } from './MascotChatDrawer';
import {
  appendTranscriptEntry,
  clearScopedMascotHistory,
  computeDragSwayDeg,
  findDirectConfirmableProposalEntry,
  isDirectConfirmEditCommand,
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
} from './mascotInteraction';
import {
  pickBeatmapIssueLine,
  pickRandomMascotLine,
  pickSoundBanter,
  pickVisitGreeting,
  type MascotFrame,
  type MascotLineResult,
} from './mascotLines';
import { extractMascotTimestamps } from './mascotLinkParser';
import {
  MASCOT_DRAWER_SIZE,
  MASCOT_SETTINGS_PANEL_SIZE,
  clampMascotPosition,
  clampMenuPosition,
  clearSavedMascotPosition,
  computeBubblePlacement,
  computeDrawerPlacement,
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
  type MascotChatterLevel,
  type MascotSettings,
} from './mascotSettings';
import { MascotSpriteCore } from './MascotSpriteCore';
import type {
  MascotBeatmapIssue,
  MascotChatContext,
  MascotChatResponse,
  MascotChatStageEvent,
  MascotEditorBridgeAdapter,
  MascotHistoryMessage,
  MascotMood,
  MascotPlayableSound,
  MascotViewName,
} from './mascotTypes';
import './MascotWidget.css';

interface LightBubbleState {
  id: number;
  text: string;
  sweat?: boolean;
  showOpenChat?: boolean;
  showMapsetTools?: boolean;
}

interface PendingQuietNotice {
  key: string;
  text: string;
  mood: MascotMood;
  sweat?: boolean;
}

export interface MascotWidgetCoreProps {
  platform: 'web' | 'desktop';
  view: MascotViewName;
  userId: number | null;
  username: string | null;
  previousSeenAt: string | null;
  meChecked: boolean;
  masterVolume: number;
  assets: Record<MascotFrame, string>;
  editorBridge: MascotEditorBridgeAdapter;
  chatApi: (
    body: MascotChatContext,
    signal?: AbortSignal,
    options?: { onStage?: (ev: MascotChatStageEvent) => void },
  ) => Promise<MascotChatResponse>;
  onNavigateLink: (href: string) => void;
  onOpenPageHelp: () => void;
  claimAudition: (stopFn: () => void) => void;
  releaseAudition: () => void;
  isEditorPlaying: boolean;
  isShortcutBlocked: (target: EventTarget | null) => boolean;
  desktopContext?: MascotChatContext['desktopContext'];
  hasSongsFolder?: boolean;
  onRunDesktopQuickAction?: (kind: MascotDesktopQuickActionLike['kind']) => Promise<void> | void;
  onOpenLocalBeatmap?: (card: MascotLocalBeatmapCardLike) => Promise<void> | void;
  onApplyLocalSkin?: (card: MascotLocalSkinCardLike) => Promise<void> | void;
  onOfflineFallback?: (
    message: string,
    opts: {
      currentUserId: number | null;
      currentView: MascotViewName;
      editorIssues: readonly MascotBeatmapIssue[];
      currentDifficulty?: string;
    },
  ) => Promise<{
    reply: string;
    mood: MascotMood;
    sweat?: boolean;
    sounds?: MascotPlayableSound[];
    localBeatmaps?: MascotLocalBeatmapCardLike[];
    quickActions?: MascotDesktopQuickActionLike[];
  }>;
}

const LOCAL_VISIT_STORAGE_KEY = 'hsb.mascot.lastVisitMs.v1';
const GREETED_SESSION_PREFIX = 'hsb.mascot.greeted.v1:';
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

export function MascotWidgetCore({
  platform,
  view,
  userId,
  username,
  previousSeenAt,
  meChecked,
  masterVolume,
  assets,
  editorBridge,
  chatApi,
  onNavigateLink,
  onOpenPageHelp,
  claimAudition,
  releaseAudition,
  isEditorPlaying,
  isShortcutBlocked,
  desktopContext,
  onRunDesktopQuickAction,
  onOpenLocalBeatmap,
  onApplyLocalSkin,
  onOfflineFallback,
}: MascotWidgetCoreProps) {
  const accountKey = userId && userId > 0 ? `u:${userId}` : 'guest';

  const [settings, setSettings] = useState<MascotSettings>(loadMascotSettings);
  const isCompactWorkspace = view === 'editor' || view === 'workshop' || view === 'beatmaps';
  const effectiveScale = resolveEffectiveScale(settings, isCompactWorkspace);
  const spriteSize = useMemo(() => resolveSpriteSize(effectiveScale), [effectiveScale]);

  const [viewport, setViewport] = useState<MascotSize>(readViewport);
  const [rawPos, setRawPos] = useState<MascotPoint>(() => {
    const vp = readViewport();
    const initialSize = resolveSpriteSize(resolveEffectiveScale(loadMascotSettings(), isCompactWorkspace));
    return loadSavedMascotPosition(vp, initialSize) ?? defaultMascotPosition(vp, initialSize);
  });
  const pos = useMemo(() => clampMascotPosition(rawPos, viewport, spriteSize), [rawPos, viewport, spriteSize]);

  const [isDragging, setIsDragging] = useState(false);
  const [liftedGlance, setLiftedGlance] = useState(false);
  const [isDodging, setIsDodging] = useState(false);
  const [mascotHover, setMascotHover] = useState(false);
  const [collapsed, setCollapsed] = useState<boolean>(() => loadMascotCollapsed(readViewport().width));

  const [drawerOpen, setDrawerOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [menuPos, setMenuPos] = useState<MascotPoint | null>(null);
  const [bubble, setBubble] = useState<LightBubbleState | null>(null);
  const [blinking, setBlinking] = useState(false);
  const [mood, setMood] = useState<MascotMood>('normal');

  const [history, setHistory] = useState<MascotHistoryMessage[]>(() => loadScopedMascotHistory(userId));
  const [transcript, setTranscript] = useState<MascotChatEntry[]>([]);
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [stageLabel, setStageLabel] = useState('思考中…');
  const [selectedClarifyIds, setSelectedClarifyIds] = useState<string[]>([]);
  const [playingSoundKey, setPlayingSoundKey] = useState<string | null>(null);
  const [pendingQuietNotices, setPendingQuietNotices] = useState<PendingQuietNotice[]>([]);

  const audioRef = useRef<HTMLAudioElement | null>(null);
  const lastPresetRef = useRef<string | null>(null);
  const pendingFollowUpRef = useRef<MascotLineResult | null>(null);
  const bubbleSeqRef = useRef(0);
  const entrySeqRef = useRef(0);
  const requestGenRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);
  const absenceDaysRef = useRef<number | null>(null);
  const announcedIssuesRef = useRef<Set<string>>(new Set());
  const lastSoundBanterAtRef = useRef(0);
  const lastIssueNoticeAtRef = useRef(0);
  const pokeTimestampsRef = useRef<number[]>([]);
  const lastChattedBeatmapKeyRef = useRef('');
  const lastChattedDiffVersionRef = useRef('');
  const loadedAccountKeyRef = useRef(accountKey);
  const dragRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    origX: number;
    origY: number;
    moved: boolean;
    lastX: number;
    lastAt: number;
    swayDeg: number;
  } | null>(null);
  const suppressNextClickRef = useRef(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const settingsRefEl = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const drawerOpenRef = useRef(drawerOpen);
  const transcriptRef = useRef(transcript);
  const activePreviewOwnerRef = useRef<{ entryId: number; proposalId: string } | null>(null);
  const previewReqGenRef = useRef(0);
  const mountedRef = useRef(true);
  const releaseAuditionRef = useRef(releaseAudition);
  const claimAuditionRef = useRef(claimAudition);
  const prevViewportWidthRef = useRef(viewport.width);
  const collapseMascotRef = useRef<(persist?: boolean) => void>(() => {});
  useEffect(() => {
    drawerOpenRef.current = drawerOpen;
  }, [drawerOpen]);
  useEffect(() => {
    transcriptRef.current = transcript;
  }, [transcript]);
  useEffect(() => {
    releaseAuditionRef.current = releaseAudition;
    claimAuditionRef.current = claimAudition;
  }, [releaseAudition, claimAudition]);

  const showLightBubble = useCallback(
    (
      text: string,
      opts?: { mood?: MascotMood; sweat?: boolean; showOpenChat?: boolean; showMapsetTools?: boolean },
    ) => {
      if (drawerOpenRef.current) return;
      bubbleSeqRef.current += 1;
      if (opts?.mood) setMood(opts.mood);
      setBubble({
        id: bubbleSeqRef.current,
        text,
        sweat: opts?.sweat,
        showOpenChat: opts?.showOpenChat,
        showMapsetTools: opts?.showMapsetTools,
      });
    },
    [],
  );

  const stopBubbleAudio = useCallback(() => {
    const audio = audioRef.current;
    if (audio) {
      audio.onended = null;
      audio.onerror = null;
      audio.pause();
      audio.src = '';
      audioRef.current = null;
      releaseAuditionRef.current();
    }
    setPlayingSoundKey(null);
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      requestGenRef.current += 1;
      abortRef.current?.abort();
      abortRef.current = null;
      stopBubbleAudio();
    };
  }, [stopBubbleAudio]);

  // 持久化设置
  useEffect(() => {
    saveMascotSettings(settings);
  }, [settings]);

  // 视口变化：仅跨窄屏阈值时走完整 collapseMascot() 清理音频、抽屉、气泡与预览
  useEffect(() => {
    const onResize = () => {
      const next = readViewport();
      const prevWidth = prevViewportWidthRef.current;
      prevViewportWidthRef.current = next.width;
      setViewport(next);
      if (prevWidth > MASCOT_NARROW_VIEWPORT_MAX_WIDTH && next.width <= MASCOT_NARROW_VIEWPORT_MAX_WIDTH) {
        collapseMascotRef.current(false);
      }
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  // 账号切换隔离：先切 loadedAccountKeyRef 并读取新账号历史，禁止把旧账号 history 写入新账号键
  useEffect(() => {
    if (loadedAccountKeyRef.current !== accountKey) {
      loadedAccountKeyRef.current = accountKey;
      requestGenRef.current += 1;
      previewReqGenRef.current += 1;
      activePreviewOwnerRef.current = null;
      abortRef.current?.abort();
      editorBridge.clearGeometryPreview();
      setSending(false);
      setBubble(null);
      setDraft('');
      setTranscript([]);
      setPendingQuietNotices([]);
      setSelectedClarifyIds([]);
      pendingFollowUpRef.current = null;
      lastChattedBeatmapKeyRef.current = '';
      lastChattedDiffVersionRef.current = '';
      setHistory(loadScopedMascotHistory(userId));
      return;
    }
    saveScopedMascotHistory(userId, history);
  }, [accountKey, userId, history, editorBridge]);

  // 轻量气泡自动消失（有操作按钮时稍长）
  useEffect(() => {
    if (!bubble) return;
    const ms = bubble.showMapsetTools ? 12_000 : 5_600;
    const timer = window.setTimeout(() => {
      const follow = pendingFollowUpRef.current;
      if (follow) {
        pendingFollowUpRef.current = null;
        showLightBubble(follow.text, { mood: follow.mood, sweat: follow.sweat });
        return;
      }
      setBubble((cur) => (cur && cur.id === bubble.id ? null : cur));
    }, ms);
    return () => window.clearTimeout(timer);
  }, [bubble, showLightBubble]);

  // 眨眼与提起来偷瞄
  useEffect(() => {
    if (collapsed || sending) return;
    let alive = true;
    let t1: number | null = null;
    let t2: number | null = null;
    const schedule = () => {
      t1 = window.setTimeout(() => {
        if (!alive) return;
        setBlinking(true);
        t2 = window.setTimeout(() => {
          if (!alive) return;
          setBlinking(false);
          schedule();
        }, 140);
      }, 2800 + Math.floor(Math.random() * 4200));
    };
    schedule();
    return () => {
      alive = false;
      if (t1 !== null) window.clearTimeout(t1);
      if (t2 !== null) window.clearTimeout(t2);
    };
  }, [collapsed, sending]);

  useEffect(() => {
    if (!isDragging || collapsed) return;
    let alive = true;
    let t1: number | null = null;
    let t2: number | null = null;
    const schedule = () => {
      t1 = window.setTimeout(() => {
        if (!alive) return;
        setLiftedGlance(true);
        t2 = window.setTimeout(() => {
          if (!alive) return;
          setLiftedGlance(false);
          schedule();
        }, 850);
      }, 1700 + Math.floor(Math.random() * 1400));
    };
    schedule();
    return () => {
      alive = false;
      if (t1 !== null) window.clearTimeout(t1);
      if (t2 !== null) window.clearTimeout(t2);
    };
  }, [isDragging, collapsed]);

  // 登录/深夜问候
  useEffect(() => {
    if (!settings.enabled || !settings.greetOnVisit || collapsed || !meChecked) return;
    const key = `${GREETED_SESSION_PREFIX}${accountKey}`;
    try {
      if (window.sessionStorage.getItem(key) === '1') return;
    } catch {
      return;
    }
    const lastLocal = readLocalVisitMs();
    const greeting = pickVisitGreeting({
      username,
      previousSeenAt,
      lastLocalVisitMs: lastLocal,
      isGuest: !userId,
      platform,
    });
    writeLocalVisitMs(Date.now());
    try {
      window.sessionStorage.setItem(key, '1');
    } catch {
      /* ignore */
    }
    if (greeting) {
      absenceDaysRef.current = greeting.absenceDays;
      const timer = window.setTimeout(() => {
        showLightBubble(greeting.text, { mood: greeting.mood, sweat: greeting.sweat });
      }, 0);
      return () => window.clearTimeout(timer);
    }
  }, [settings.enabled, settings.greetOnVisit, collapsed, meChecked, accountKey, username, previousSeenAt, userId, platform, showLightBubble]);

  // 编辑器主动自检轻提醒（播放时静默收纳为角标）
  useEffect(() => {
    if (!settings.enabled || !settings.editorChecks || view !== 'editor' || collapsed) return;
    return editorBridge.subscribeState((next) => {
      if (!next.active || next.issues.length === 0) return;
      const cfg = chatterConfig(settings.chatterLevel);
      const now = Date.now();
      for (const issue of next.issues) {
        const sig = `${next.beatmapKey}|${next.difficultyId}|${issue.signature}`;
        if (announcedIssuesRef.current.has(sig)) continue;
        const line = pickBeatmapIssueLine(issue);
        if (isEditorPlaying || drawerOpenRef.current) {
          announcedIssuesRef.current.add(sig);
          setPendingQuietNotices((prev) =>
            prev.some((p) => p.key === sig) ? prev : [...prev.slice(-4), { key: sig, text: line.text, mood: line.mood, sweat: line.sweat }],
          );
          break;
        }
        if (now - lastIssueNoticeAtRef.current < cfg.issueCooldownMs) break;
        announcedIssuesRef.current.add(sig);
        lastIssueNoticeAtRef.current = now;
        showLightBubble(line.text, { mood: line.mood, sweat: line.sweat, showMapsetTools: true, showOpenChat: true });
        break;
      }
    });
  }, [settings.enabled, settings.editorChecks, settings.chatterLevel, view, collapsed, isEditorPlaying, editorBridge, showLightBubble]);

  // 选音效随机吐槽
  useEffect(() => {
    if (!settings.enabled || !settings.soundBanter || view !== 'editor' || collapsed || isEditorPlaying) return;
    return editorBridge.subscribeSoundEvent((ev) => {
      if (drawerOpenRef.current) return;
      const cfg = chatterConfig(settings.chatterLevel);
      const now = Date.now();
      if (now - lastSoundBanterAtRef.current < cfg.soundCooldownMs) return;
      if (Math.random() > cfg.soundChance) return;
      lastSoundBanterAtRef.current = now;
      const line = pickSoundBanter(ev);
      showLightBubble(line.text, { mood: line.mood, sweat: line.sweat });
    });
  }, [settings.enabled, settings.soundBanter, settings.chatterLevel, view, collapsed, isEditorPlaying, editorBridge, showLightBubble]);

  // Alt+/ 打开/关闭对话抽屉，Esc 关闭弹层
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.altKey && e.key === '/') {
        if (isShortcutBlocked(e.target)) return;
        e.preventDefault();
        setCollapsed(false);
        saveMascotCollapsed(false);
        setBubble(null);
        setMenuPos(null);
        setSettingsOpen(false);
        setDrawerOpen((open) => !open);
        return;
      }
      if (e.key === 'Escape') {
        if (
          e.defaultPrevented ||
          document.querySelector(
            '.hsb-confirm-dialog, [data-hsb-select-content], [data-slot="dialog-content"], [data-slot="alert-dialog-content"], [data-editor-modal="true"]',
          )
        ) {
          return;
        }
        if (menuPos) setMenuPos(null);
        else if (settingsOpen) setSettingsOpen(false);
        else if (drawerOpen) setDrawerOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [menuPos, settingsOpen, drawerOpen, isShortcutBlocked]);

  // 定位菜单 & 点击外部关闭菜单/设置面板
  useLayoutEffect(() => {
    if (!menuPos || !menuRef.current) return;
    const rect = menuRef.current.getBoundingClientRect();
    const clamped = clampMenuPosition(menuPos, { width: rect.width || 210, height: rect.height || 220 }, viewport);
    menuRef.current.style.left = `${clamped.x}px`;
    menuRef.current.style.top = `${clamped.y}px`;
  }, [menuPos, viewport]);

  useEffect(() => {
    if (!menuPos && !settingsOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node;
      if (menuPos && !menuRef.current?.contains(target)) setMenuPos(null);
      if (settingsOpen && !settingsRefEl.current?.contains(target)) setSettingsOpen(false);
    };
    window.addEventListener('pointerdown', onPointerDown, true);
    return () => window.removeEventListener('pointerdown', onPointerDown, true);
  }, [menuPos, settingsOpen]);

  const stopCurrentGeneration = useCallback(() => {
    requestGenRef.current += 1;
    abortRef.current?.abort();
    abortRef.current = null;
    setSending(false);
    setStageLabel('');
  }, []);

  const openDrawer = useCallback(() => {
    setBubble(null);
    setMenuPos(null);
    setSettingsOpen(false);
    setDrawerOpen(true);
    setPendingQuietNotices([]);
  }, []);

  const handleTogglePlaySound = useCallback(
    (sound: MascotPlayableSound) => {
      if (playingSoundKey === sound.entryKey) {
        stopBubbleAudio();
        return;
      }
      stopBubbleAudio();
      const audio = new Audio(sound.streamUrl);
      audio.volume = Math.max(0, Math.min(1, masterVolume));
      claimAuditionRef.current(() => stopBubbleAudio());
      audioRef.current = audio;
      setPlayingSoundKey(sound.entryKey);
      audio.onended = () => {
        if (audioRef.current !== audio) return;
        stopBubbleAudio();
      };
      audio.onerror = () => {
        if (audioRef.current !== audio) return;
        stopBubbleAudio();
        toast.error('试听失败，请确认文件可用');
      };
      void audio.play().catch(() => {
        if (audioRef.current !== audio) return;
        stopBubbleAudio();
      });
    },
    [playingSoundKey, stopBubbleAudio, masterVolume],
  );

  const handleConfirmEdit = useCallback(
    async (targetId: number, proposal: MascotEditProposal) => {
      const startAccountKey = loadedAccountKeyRef.current;
      setTranscript((prev) => prev.map((e) => (e.id === targetId ? { ...e, editStatus: 'applying' } : e)));
      let res: Awaited<ReturnType<MascotEditorBridgeAdapter['applyEdit']>>;
      try {
        res = await editorBridge.applyEdit(proposal);
      } catch (err) {
        res = { ok: false, error: err instanceof Error ? err.message : '应用修改失败，请重试。' };
      }
      if (!mountedRef.current || loadedAccountKeyRef.current !== startAccountKey) return;
      if (!res.ok) {
        toast.error(res.error);
        const previewGen = ++previewReqGenRef.current;
        let refreshedPreview: MascotChatEntry['editPreview'] = null;
        if (view === 'editor') {
          try {
            refreshedPreview = await editorBridge.previewEdit(proposal);
          } catch {
            refreshedPreview = null;
          }
        }
        if (!mountedRef.current || loadedAccountKeyRef.current !== startAccountKey) {
          return;
        }
        if (previewGen !== previewReqGenRef.current) {
          setTranscript((prev) =>
            prev.map((e) =>
              e.id === targetId && e.editStatus === 'applying'
                ? { ...e, editStatus: 'pending', editPreview: null }
                : e,
            ),
          );
          return;
        }
        if (refreshedPreview?.canApply) {
          activePreviewOwnerRef.current = { entryId: targetId, proposalId: proposal.id };
        } else if (activePreviewOwnerRef.current?.entryId === targetId) {
          activePreviewOwnerRef.current = null;
        }
        setTranscript((prev) =>
          prev.map((e) => {
            if (e.id === targetId) return { ...e, editStatus: 'pending', editPreview: refreshedPreview };
            if (refreshedPreview?.canApply && e.editProposal && e.editStatus === 'pending') {
              return { ...e, editPreview: null };
            }
            return e;
          }),
        );
        return;
      }
      activePreviewOwnerRef.current = null;
      const savedKey = editorBridge.readProjectSaveKey() ?? '';
      setMood('happy');
      toast.success('已应用十云的修改');
      setTranscript((prev) =>
        prev.map((e) => {
          if (e.id === targetId) {
            return {
              ...e,
              editStatus: 'applied',
              rollbackToken: res.rollbackToken,
              editApplySummary: res.summary,
              editSaved: false,
              appliedProjectKey: savedKey,
            };
          }
          if (e.editProposal && e.editStatus === 'pending') {
            return { ...e, editPreview: null };
          }
          return e;
        }),
      );
    },
    [editorBridge, view],
  );

  const handleCancelEdit = useCallback(
    (targetId: number) => {
      const targetEntry = transcriptRef.current.find((e) => e.id === targetId);
      const proposalId = targetEntry?.editProposal?.id;
      if (proposalId) {
        editorBridge.clearGeometryPreview(proposalId);
        if (
          activePreviewOwnerRef.current?.entryId === targetId ||
          activePreviewOwnerRef.current?.proposalId === proposalId
        ) {
          activePreviewOwnerRef.current = null;
        }
      }
      setMood('normal');
      setTranscript((prev) =>
        prev.map((e) => (e.id === targetId ? { ...e, editProposal: undefined, editPreview: undefined } : e)),
      );
    },
    [editorBridge],
  );

  const handleRePreviewEdit = useCallback(
    async (targetId: number, proposal: MascotEditProposal) => {
      if (view !== 'editor') return;
      const startAccountKey = loadedAccountKeyRef.current;
      const previewGen = ++previewReqGenRef.current;
      let nextPreview: MascotChatEntry['editPreview'] = null;
      try {
        nextPreview = await editorBridge.previewEdit(proposal);
      } catch (err) {
        toast.error(err instanceof Error ? err.message : '重新预览失败，请稍后重试。');
        nextPreview = null;
      }
      if (
        !mountedRef.current ||
        loadedAccountKeyRef.current !== startAccountKey ||
        previewGen !== previewReqGenRef.current
      ) {
        return;
      }
      if (nextPreview?.canApply) {
        activePreviewOwnerRef.current = { entryId: targetId, proposalId: proposal.id };
      } else if (activePreviewOwnerRef.current?.entryId === targetId) {
        activePreviewOwnerRef.current = null;
      }
      setTranscript((prev) =>
        prev.map((e) => {
          if (e.id === targetId) return { ...e, editPreview: nextPreview };
          if (nextPreview?.canApply && e.editProposal && e.editStatus === 'pending') {
            return { ...e, editPreview: null };
          }
          return e;
        }),
      );
    },
    [editorBridge, view],
  );

  const handleCancelClarify = useCallback((targetId: number) => {
    setSelectedClarifyIds([]);
    setTranscript((prev) => prev.map((e) => (e.id === targetId ? { ...e, clarification: undefined } : e)));
  }, []);

  const handleSwitchObjectsAndPreview = useCallback(
    async (targetId: number, proposal: MascotEditProposal) => {
      if (!editorBridge.switchToObjectsMode()) {
        toast.info('当前处于只读模式，无法切换物件编辑模式');
        return;
      }
      const startAccountKey = loadedAccountKeyRef.current;
      const previewGen = ++previewReqGenRef.current;
      const nextPreview = await editorBridge.previewEdit(proposal);
      if (
        !mountedRef.current ||
        loadedAccountKeyRef.current !== startAccountKey ||
        previewGen !== previewReqGenRef.current
      ) {
        return;
      }
      if (nextPreview?.canApply) {
        activePreviewOwnerRef.current = { entryId: targetId, proposalId: proposal.id };
      } else if (activePreviewOwnerRef.current?.entryId === targetId) {
        activePreviewOwnerRef.current = null;
      }
      setTranscript((prev) =>
        prev.map((e) => {
          if (e.id === targetId) return { ...e, editPreview: nextPreview };
          if (nextPreview?.canApply && e.editProposal && e.editStatus === 'pending') {
            return { ...e, editPreview: null };
          }
          return e;
        }),
      );
    },
    [editorBridge],
  );

  const handleRollbackEdit = useCallback(
    async (targetId: number, token: MascotEditRollbackToken) => {
      const res = await editorBridge.rollbackEdit(token);
      if (res.ok) {
        toast.success(res.message);
        setMood('normal');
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
    },
    [editorBridge],
  );

  const handleSaveAfterEdit = useCallback(
    async (targetId: number, expectedProjectKey?: string) => {
      const ok = await editorBridge.triggerSave(expectedProjectKey);
      if (ok) {
        setTranscript((prev) => prev.map((e) => (e.id === targetId ? { ...e, editSaved: true } : e)));
      }
    },
    [editorBridge],
  );

  const sendMessageText = useCallback(
    async (raw: string) => {
      const text = raw.trim();
      if (!text || sending) return;

      // 仅当在编辑器中且对话末尾紧邻待确认的可应用提案时，用户输入「确认/应用」才直接执行
      const latestPending = findDirectConfirmableProposalEntry(transcript, view);
      if (latestPending?.editProposal && isDirectConfirmEditCommand(text)) {
        setDraft('');
        await handleConfirmEdit(latestPending.id, latestPending.editProposal);
        return;
      }

      setDraft('');
      setSelectedClarifyIds([]);
      openDrawer();
      entrySeqRef.current += 1;
      setTranscript((prev) =>
        appendTranscriptEntry(prev, {
          id: entrySeqRef.current,
          role: 'user',
          text,
          createdAt: Date.now(),
        }),
      );

      requestGenRef.current += 1;
      const gen = requestGenRef.current;
      abortRef.current?.abort();
      const ctrl = new AbortController();
      abortRef.current = ctrl;

      setSending(true);
      setStageLabel('正在思考…');

      const historyForApi = history.slice(-MAX_MASCOT_HISTORY_ITEMS);
      const editorState = view === 'editor' ? editorBridge.readLiveState() : null;
      const requestEditorContextKey = view === 'editor' ? editorBridge.readContextKey() : null;
      const currentDiffName = editorState?.difficultyVersion || '';

      try {
        const mapset =
          view === 'editor' && settings.shareEditorContext && editorState?.active
            ? await editorBridge.readMapsetSnapshot(text)
            : null;
        if (gen !== requestGenRef.current) return;

        const switchedFrom =
          view === 'editor' &&
          lastChattedDiffVersionRef.current &&
          currentDiffName &&
          lastChattedDiffVersionRef.current !== currentDiffName
            ? lastChattedDiffVersionRef.current
            : undefined;

        const editorContext =
          view === 'editor' && settings.shareEditorContext && editorState?.active
            ? {
                summary:
                  editorState.issues.length > 0
                    ? `当前难度「${currentDiffName || '当前'}」检测到：${editorState.issues.map((i) => i.summary).join('；')}`
                    : `当前难度「${currentDiffName || '当前'}」未检测到绿线重叠、超屏、叠物或脱拍问题。`,
                ...(currentDiffName ? { currentDifficulty: currentDiffName } : {}),
                ...(switchedFrom ? { switchedFromDifficulty: switchedFrom } : {}),
                ...(mapset ? { mapset } : {}),
              }
            : undefined;

        if (view === 'editor' && editorState?.beatmapKey) {
          lastChattedBeatmapKeyRef.current = editorState.beatmapKey;
          lastChattedDiffVersionRef.current = currentDiffName;
        }

        const res = await chatApi(
          {
            message: text,
            history: historyForApi,
            currentView: view,
            editorContext,
            visitContext: { absenceDays: absenceDaysRef.current, localHour: new Date().getHours() },
            platform,
            ...(desktopContext ? { desktopContext } : {}),
          },
          ctrl.signal,
          {
            onStage: (ev) => {
              if (gen !== requestGenRef.current) return;
              setStageLabel(ev.label);
            },
          },
        );
        if (gen !== requestGenRef.current) return;

        const mapChanged = Boolean(
          res.editProposal &&
            view === 'editor' &&
            (!settings.shareEditorContext || editorBridge.readContextKey() !== requestEditorContextKey),
        );
        let editPreview = null;
        let previewGen = 0;
        if (res.editProposal && view === 'editor' && !mapChanged) {
          previewGen = ++previewReqGenRef.current;
          editPreview = await editorBridge.previewEdit(res.editProposal);
          if (gen !== requestGenRef.current) return;
        }
        const finalReply = mapChanged ? `${res.reply}\n谱面已变化，请重新提出修改请求。` : res.reply;
        const finalProposal = mapChanged ? undefined : res.editProposal;
        const previewStillLatest = !previewGen || previewGen === previewReqGenRef.current;
        const effectivePreview = previewStillLatest ? editPreview : null;
        const claimedPreview = Boolean(finalProposal && effectivePreview?.canApply);

        setMood(res.mood);
        setHistory((prev) =>
          [...prev, { role: 'user' as const, content: text }, { role: 'assistant' as const, content: finalReply }].slice(
            -MAX_MASCOT_HISTORY_ITEMS,
          ),
        );

        let jumpTargets: MascotBubbleJumpTarget[] | undefined;
        if (view === 'editor' && editorState?.active) {
          const seenMs = new Set<number>();
          const targets: MascotBubbleJumpTarget[] = [];
          for (const hit of extractMascotTimestamps(finalReply)) {
            if (seenMs.has(hit.timeMs) || targets.length >= 4) continue;
            seenMs.add(hit.timeMs);
            const matched = editorState.issues.find((i) => Math.abs(i.firstTimeMs - hit.timeMs) <= 2);
            targets.push({ timeMs: hit.timeMs, objectId: matched?.firstObjectId, label: `跳到 ${formatEditorTimestamp(hit.timeMs)}` });
          }
          if (targets.length > 0) jumpTargets = targets;
        }

        entrySeqRef.current += 1;
        const nextEntryId = entrySeqRef.current;
        if (claimedPreview && finalProposal) {
          activePreviewOwnerRef.current = { entryId: nextEntryId, proposalId: finalProposal.id };
        }
        setTranscript((prev) =>
          appendTranscriptEntry(
            claimedPreview
              ? prev.map((e) => (e.editProposal && e.editStatus === 'pending' ? { ...e, editPreview: null } : e))
              : prev,
            {
              id: nextEntryId,
              role: 'assistant',
              text: finalReply,
              createdAt: Date.now(),
              mood: res.mood,
              sounds: res.sounds,
              jumpTargets,
              clarification: res.clarification,
              editProposal: finalProposal,
              editPreview: effectivePreview,
              editStatus: finalProposal ? 'pending' : undefined,
            },
          ),
        );
      } catch (err: unknown) {
        if (gen !== requestGenRef.current) return;
        if (err instanceof Error && err.name === 'AbortError') return;
        const status =
          typeof err === 'object' && err !== null && 'status' in err ? Number((err as { status: unknown }).status) : 0;
        if (status === 429) {
          const msg = err instanceof Error ? err.message : '问得太快了，等会再试。';
          setMood('speechless');
          toast.error(msg);
          return;
        }
        if (onOfflineFallback) {
          const fallback = await onOfflineFallback(text, {
            currentUserId: userId,
            currentView: view,
            editorIssues: editorState?.issues ?? [],
            currentDifficulty: currentDiffName || undefined,
          });
          if (gen !== requestGenRef.current) return;
          setMood(fallback.mood);
          entrySeqRef.current += 1;
          setTranscript((prev) =>
            appendTranscriptEntry(prev, {
              id: entrySeqRef.current,
              role: 'assistant',
              text: fallback.reply,
              createdAt: Date.now(),
              mood: fallback.mood,
              sweat: fallback.sweat,
              sounds: fallback.sounds,
              localBeatmaps: fallback.localBeatmaps,
              quickActions: fallback.quickActions,
            }),
          );
          return;
        }
        const errMsg = err instanceof Error ? err.message : '「十云」暂时连不上，稍后再试。';
        setMood('speechless');
        entrySeqRef.current += 1;
        setTranscript((prev) =>
          appendTranscriptEntry(prev, {
            id: entrySeqRef.current,
            role: 'assistant',
            text: errMsg,
            createdAt: Date.now(),
            mood: 'speechless',
          }),
        );
      } finally {
        if (gen === requestGenRef.current) {
          setSending(false);
          setStageLabel('');
        }
      }
    },
    [
      sending,
      transcript,
      handleConfirmEdit,
      openDrawer,
      history,
      view,
      editorBridge,
      settings.shareEditorContext,
      chatApi,
      platform,
      desktopContext,
      onOfflineFallback,
      userId,
    ],
  );

  const handleClearHistory = useCallback(() => {
    stopCurrentGeneration();
    previewReqGenRef.current += 1;
    activePreviewOwnerRef.current = null;
    editorBridge.clearGeometryPreview();
    clearScopedMascotHistory(userId);
    setHistory([]);
    setTranscript([]);
    setSelectedClarifyIds([]);
    toast.success('已清空对话记忆');
  }, [stopCurrentGeneration, editorBridge, userId]);

  const handlePointerDown = (e: ReactPointerEvent<HTMLButtonElement>) => {
    if (e.button !== 0) return;
    setMenuPos(null);
    setSettingsOpen(false);
    e.currentTarget.setPointerCapture(e.pointerId);
    dragRef.current = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      origX: pos.x,
      origY: pos.y,
      moved: false,
      lastX: e.clientX,
      lastAt: performance.now(),
      swayDeg: 0,
    };
  };

  const handlePointerMove = (e: ReactPointerEvent<HTMLButtonElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    const dx = e.clientX - drag.startX;
    const dy = e.clientY - drag.startY;
    if (!drag.moved && Math.hypot(dx, dy) >= DRAG_THRESHOLD_PX) {
      drag.moved = true;
      setIsDragging(true);
    }
    if (!drag.moved) return;
    const now = performance.now();
    drag.swayDeg = computeDragSwayDeg(e.clientX - drag.lastX, now - drag.lastAt, drag.swayDeg);
    drag.lastX = e.clientX;
    drag.lastAt = now;
    stageRef.current?.style.setProperty('--mascot-drag-tilt', `${drag.swayDeg}deg`);
    setRawPos(clampMascotPosition({ x: drag.origX + dx, y: drag.origY + dy }, viewport, spriteSize));
  };

  const finishDrag = (e: ReactPointerEvent<HTMLButtonElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    dragRef.current = null;
    stageRef.current?.style.removeProperty('--mascot-drag-tilt');
    if (e.currentTarget.hasPointerCapture?.(e.pointerId)) {
      try {
        e.currentTarget.releasePointerCapture(e.pointerId);
      } catch {
        /* ignore */
      }
    }
    if (e.type === 'pointercancel') {
      suppressNextClickRef.current = false;
      if (drag.moved) {
        setIsDragging(false);
        setLiftedGlance(false);
      }
      return;
    }
    if (drag.moved) {
      suppressNextClickRef.current = true;
      setIsDragging(false);
      setLiftedGlance(false);
      const next = clampMascotPosition(
        { x: drag.origX + (e.clientX - drag.startX), y: drag.origY + (e.clientY - drag.startY) },
        viewport,
        spriteSize,
      );
      setRawPos(next);
      saveMascotPosition(next);
      const line = pickDragDropLine();
      if (line) showLightBubble(line.text, { mood: line.mood, sweat: line.sweat });
    }
  };

  const handleMascotClick = () => {
    if (suppressNextClickRef.current) {
      suppressNextClickRef.current = false;
      return;
    }
    const poke = nextPokeReaction(pokeTimestampsRef.current);
    pokeTimestampsRef.current = poke.timestamps;
    if (poke.tier === 'dodge') {
      setIsDodging(true);
      window.setTimeout(() => setIsDodging(false), 380);
    }
    if (poke.line) {
      showLightBubble(poke.line.text, { mood: poke.line.mood, sweat: poke.line.sweat, showOpenChat: true });
      return;
    }
    const picked = pickRandomMascotLine(view, lastPresetRef.current);
    lastPresetRef.current = picked.text;
    pendingFollowUpRef.current = picked.followUp ?? null;
    showLightBubble(picked.text, { mood: picked.mood, sweat: picked.sweat, showOpenChat: true });
  };

  const handleContextMenu = (e: ReactMouseEvent<HTMLButtonElement>) => {
    e.preventDefault();
    setSettingsOpen(false);
    setMenuPos({ x: e.clientX, y: e.clientY });
  };

  const resetPosition = () => {
    clearSavedMascotPosition();
    setRawPos(defaultMascotPosition(viewport, spriteSize));
    setMenuPos(null);
    showLightBubble('回到角落了。', { mood: 'normal' });
  };

  const collapseMascot = useCallback(
    (persist = true) => {
      stopCurrentGeneration();
      previewReqGenRef.current += 1;
      activePreviewOwnerRef.current = null;
      editorBridge.clearGeometryPreview();
      setMenuPos(null);
      setSettingsOpen(false);
      setDrawerOpen(false);
      stopBubbleAudio();
      pendingFollowUpRef.current = null;
      setBubble(null);
      setCollapsed(true);
      if (persist) saveMascotCollapsed(true);
    },
    [stopCurrentGeneration, editorBridge, stopBubbleAudio],
  );
  useEffect(() => {
    collapseMascotRef.current = collapseMascot;
  }, [collapseMascot]);

  if (!settings.enabled) return null;

  if (collapsed) {
    return (
      <button
        type="button"
        className="hsb-mascot-collapsed-pill"
        onClick={() => {
          setCollapsed(false);
          saveMascotCollapsed(false);
        }}
        title="展开看板娘「十云」"
        aria-label="展开看板娘 十云"
      >
        <PanelTopOpen size={14} />
        <span>十云</span>
      </button>
    );
  }

  const bubblePlacement = computeBubblePlacement(pos, spriteSize, viewport, 276);
  const settingsPlacement = computeSettingsPanelPlacement(pos, spriteSize, viewport, MASCOT_SETTINGS_PANEL_SIZE);
  const drawerPlacement = computeDrawerPlacement(pos, spriteSize, viewport, MASCOT_DRAWER_SIZE);
  const scalePercent = Math.round(effectiveScale * 100);
  const quickChatOnRight = pos.x + spriteSize.width * 0.2 - 38 < 8;
  const showQuickBtns = mascotHover && !isDragging && !menuPos && !settingsOpen;

  return (
    <>
      {bubble && !drawerOpen && (
        <div
          className="hsb-mascot-bubble"
          style={{
            left: `${bubblePlacement.left}px`,
            width: `${bubblePlacement.width}px`,
            ...(bubblePlacement.place === 'top'
              ? { bottom: `${bubblePlacement.bottom}px` }
              : { top: `${bubblePlacement.top}px` }),
          }}
          role="status"
          aria-live="polite"
        >
          <div>{bubble.text}</div>
          {(bubble.showOpenChat || bubble.showMapsetTools) && (
            <div className="hsb-mascot-bubble-actions">
              {bubble.showMapsetTools && (
                <button
                  type="button"
                  className="hsb-mascot-bubble-cta"
                  onClick={() => {
                    setBubble(null);
                    editorBridge.openMapsetTools?.();
                  }}
                >
                  <Wrench size={11} />
                  <span>图集工具与自检</span>
                </button>
              )}
              {bubble.showOpenChat && (
                <button
                  type="button"
                  className="hsb-mascot-bubble-cta is-ghost"
                  onClick={openDrawer}
                >
                  <MessagesSquare size={11} />
                  <span>打开对话</span>
                </button>
              )}
            </div>
          )}
        </div>
      )}

      {drawerOpen && (
        <MascotChatDrawer
          placement={drawerPlacement}
          isEditor={view === 'editor'}
          entries={transcript}
          sending={sending}
          stageLabel={stageLabel}
          draft={draft}
          onDraftChange={setDraft}
          onSend={(text) => void sendMessageText(text)}
          onStop={stopCurrentGeneration}
          playingSoundKey={playingSoundKey}
          selectedClarifyIds={selectedClarifyIds}
          onToggleClarifyId={(id) =>
            setSelectedClarifyIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]))
          }
          onConfirmEdit={(id, p) => void handleConfirmEdit(id, p)}
          onCancelEdit={handleCancelEdit}
          onRePreviewEdit={(id, p) => void handleRePreviewEdit(id, p)}
          onCancelClarify={handleCancelClarify}
          onSwitchObjectsAndPreview={(id, p) => void handleSwitchObjectsAndPreview(id, p)}
          onRollbackEdit={(id, t) => void handleRollbackEdit(id, t)}
          onSaveAfterEdit={(id, key) => void handleSaveAfterEdit(id, key)}
          onTogglePlaySound={handleTogglePlaySound}
          onAddSampleToEditor={(entryKey, filename) => {
            if (!editorBridge.openAddSample(entryKey, filename)) {
              toast.info('请先在编辑器打开一张谱面');
            }
          }}
          onNavigateLink={onNavigateLink}
          onOpenLocalBeatmap={onOpenLocalBeatmap ? (bm) => void onOpenLocalBeatmap(bm) : undefined}
          onApplyLocalSkin={onApplyLocalSkin ? (sk) => void onApplyLocalSkin(sk) : undefined}
          onRunQuickAction={onRunDesktopQuickAction ? (kind) => void onRunDesktopQuickAction(kind) : undefined}
          onJumpIssue={(timeMs, objectId) => {
            editorBridge.jumpToIssue(timeMs, objectId);
          }}
        />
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
            <button type="button" className="hsb-mascot-icon-btn" aria-label="关闭设置" onClick={() => setSettingsOpen(false)}>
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
                  <button type="button" className="hsb-mascot-mini-btn" onClick={() => setSettings((s) => ({ ...s, scale: null }))}>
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
              onChange={(e) => setSettings((s) => ({ ...s, scale: clampMascotScale(Number(e.target.value) / 100) }))}
            />
          </div>
          <div className="hsb-mascot-setting-block">
            <label className="hsb-mascot-toggle-row">
              <span>登录与深夜问候</span>
              <HsbCheckbox
                checked={settings.greetOnVisit}
                onCheckedChange={(checked) => setSettings((s) => ({ ...s, greetOnVisit: checked }))}
              />
            </label>
            <label className="hsb-mascot-toggle-row">
              <span>作图检查提醒</span>
              <HsbCheckbox
                checked={settings.editorChecks}
                onCheckedChange={(checked) => setSettings((s) => ({ ...s, editorChecks: checked }))}
              />
            </label>
            <label className="hsb-mascot-toggle-row">
              <span>选音效随机吐槽</span>
              <HsbCheckbox
                checked={settings.soundBanter}
                onCheckedChange={(checked) => setSettings((s) => ({ ...s, soundBanter: checked }))}
              />
            </label>
            <label className="hsb-mascot-toggle-row">
              <span>对话附带当前谱面信息</span>
              <HsbCheckbox
                checked={settings.shareEditorContext}
                onCheckedChange={(checked) => setSettings((s) => ({ ...s, shareEditorContext: checked }))}
              />
            </label>
          </div>
          <div className="hsb-mascot-setting-block">
            <div className="hsb-mascot-setting-row">
              <span>主动搭话频率</span>
            </div>
            <SegmentedControl<MascotChatterLevel>
              ariaLabel="主动搭话频率"
              size="sm"
              fullWidth
              className="hsb-mascot-seg"
              value={settings.chatterLevel}
              onValueChange={(level) => setSettings((s) => ({ ...s, chatterLevel: level }))}
              options={[
                { value: 'quiet', label: '安静' },
                { value: 'normal', label: '适中' },
                { value: 'chatty', label: '话多' },
              ]}
            />
          </div>
        </div>
      )}

      {menuPos && (
        <div ref={menuRef} className="hsb-mascot-menu" role="menu" aria-label="看板娘「十云」菜单">
          <button
            type="button"
            className="hsb-mascot-menu-item"
            role="menuitem"
            onClick={() => (drawerOpen ? setDrawerOpen(false) : openDrawer())}
          >
            <MessagesSquare size={14} />
            <span>{drawerOpen ? '收起对话面板' : '打开对话 (Alt+/)'}</span>
          </button>
          {(transcript.length > 0 || history.length > 0) && (
            <button
              type="button"
              className="hsb-mascot-menu-item"
              role="menuitem"
              onClick={() => {
                setMenuPos(null);
                handleClearHistory();
              }}
            >
              <Trash2 size={14} />
              <span>清空对话记忆</span>
            </button>
          )}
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
          <button
            type="button"
            className="hsb-mascot-menu-item"
            role="menuitem"
            onClick={() => {
              setMenuPos(null);
              onOpenPageHelp();
            }}
          >
            <CircleHelp size={14} />
            <span>查看本页帮助</span>
          </button>
          <div className="hsb-mascot-menu-sep" />
          <button type="button" className="hsb-mascot-menu-item" role="menuitem" onClick={resetPosition}>
            <Sparkles size={14} />
            <span>复位到右下角</span>
          </button>
          <button type="button" className="hsb-mascot-menu-item" role="menuitem" onClick={() => collapseMascot(true)}>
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
        onPointerEnter={() => setMascotHover(true)}
        onPointerLeave={() => setMascotHover(false)}
      >
        <MascotSpriteCore
          assets={assets}
          speaking={Boolean(bubble)}
          mood={mood}
          blinking={blinking}
          loading={sending}
          holdExpression={Boolean(bubble)}
          showSweat={Boolean(bubble?.sweat)}
          dragging={isDragging}
          liftedGlance={isDragging && liftedGlance}
        />
        <button
          type="button"
          className={`hsb-mascot-actor-hit${isDragging ? ' is-dragging' : ''}`}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={finishDrag}
          onPointerCancel={finishDrag}
          onClick={handleMascotClick}
          onContextMenu={handleContextMenu}
          title="左键：搭话 / 拖动位置 · 右键：菜单 · Alt+/：对话面板"
          aria-label="看板娘 十云（左键说话或拖动位置，右键打开菜单）"
        />
        <button
          type="button"
          className={`hsb-mascot-quick-chat${quickChatOnRight ? ' is-right' : ''}${showQuickBtns ? ' is-visible' : ''}${drawerOpen ? ' is-active' : ''}`}
          aria-label={drawerOpen ? '收起对话面板' : '打开十云对话'}
          title={drawerOpen ? '收起对话面板' : '打开对话 (Alt+/)'}
          onClick={() => (drawerOpen ? setDrawerOpen(false) : openDrawer())}
        >
          <MessagesSquare size={15} />
        </button>
        <button
          type="button"
          className={`hsb-mascot-quick-collapse${quickChatOnRight ? ' is-right' : ''}${showQuickBtns ? ' is-visible' : ''}`}
          aria-label="暂时收起十云"
          title="暂时收起十云"
          onClick={() => collapseMascot(true)}
        >
          <EyeOff size={14} />
        </button>
        {pendingQuietNotices.length > 0 && (
          <button
            type="button"
            className="hsb-mascot-quiet-badge"
            title="查看未读的谱面提醒"
            aria-label={`${pendingQuietNotices.length} 条未读提醒`}
            onClick={() => {
              const first = pendingQuietNotices[0];
              setPendingQuietNotices((prev) => prev.slice(1));
              showLightBubble(first.text, {
                mood: first.mood,
                sweat: first.sweat,
                showMapsetTools: true,
                showOpenChat: true,
              });
            }}
          >
            {pendingQuietNotices.length}
          </button>
        )}
      </div>
    </>
  );
}

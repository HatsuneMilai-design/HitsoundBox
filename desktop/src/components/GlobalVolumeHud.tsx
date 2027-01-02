import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Drum, Music2, Pause, Play, Volume1, Volume2, VolumeX } from 'lucide-react';
import { useStore } from '@/store';
import { setMasterBusVolume } from '@shared/lib/audio/masterBusVolume';
import { computeEditorVolumeHudPosition, isClientPointInPlayfieldInnerRect } from '@/editor/playfield/playfieldRect';
import { VolumeAdjuster, wheelToAmount, type VolumeChannel } from '@/editor/volume/volumeModel';
import {
  getEditorAudioSnapshot,
  setEditorEffectVolume,
  setEditorMusicVolume,
  subscribeEditorAudio,
  toggleEditorPlayback,
} from '@/lib/audio/editorAudioBridge';
import { TUTORIAL_ACTIVE_SELECTOR } from '@/lib/tutorial';
import './GlobalVolumeHud.css';

const HIDE_DELAY_MS = 1200;

export interface GlobalVolumeHudProps {
  /** 是否处于编辑器页面（编辑器页在主音量正上方并排弹出音乐与音效小胶囊）。 */
  isEditor: boolean;
  /** 是否允许在非编辑器页显示左侧编辑器播放/暂停按钮（桌面客户端 Keep-Alive 专属）。 */
  allowBackgroundTransport?: boolean;
}

const clamp01 = (v: number) => +Math.min(1, Math.max(0, Math.round(v * 100) / 100)).toFixed(2);

export function GlobalVolumeHud({ isEditor, allowBackgroundTransport = false }: GlobalVolumeHudProps) {
  const master = useStore((s) => s.volume);
  const setMaster = useStore((s) => s.setVolume);
  const editorAudio = useSyncExternalStore(subscribeEditorAudio, getEditorAudioSnapshot, getEditorAudioSnapshot);

  const [visible, setVisible] = useState(false);
  const [hovered, setHovered] = useState<VolumeChannel | null>(null);
  const [dragging, setDragging] = useState<VolumeChannel | null>(null);

  const hudRef = useRef<HTMLDivElement>(null);
  const visibleRef = useRef(false);
  const hoveredRef = useRef<VolumeChannel | null>(null);
  const overlayHoveredRef = useRef(false);
  const draggingRef = useRef<VolumeChannel | null>(null);
  const hideTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const altWheelUsedRef = useRef(false);
  const isEditorRef = useRef(isEditor);
  const lastNonZeroRef = useRef<Record<VolumeChannel, number>>({ master: 0.5, music: 0.8, effect: 0.8 });
  const adjustersRef = useRef<Record<VolumeChannel, VolumeAdjuster> | null>(null);

  useEffect(() => {
    isEditorRef.current = isEditor;
  }, [isEditor]);

  // 主音量单一真相源 → 实时驱动编辑器主总线
  useEffect(() => {
    setMasterBusVolume(master);
    if (master > 0) lastNonZeroRef.current.master = master;
  }, [master]);

  useEffect(() => {
    if (editorAudio.music > 0) lastNonZeroRef.current.music = editorAudio.music;
  }, [editorAudio.music]);

  useEffect(() => {
    if (editorAudio.effect > 0) lastNonZeroRef.current.effect = editorAudio.effect;
  }, [editorAudio.effect]);

  const scheduleHide = useCallback(() => {
    if (hideTimerRef.current !== null) clearTimeout(hideTimerRef.current);
    hideTimerRef.current = setTimeout(() => {
      hideTimerRef.current = null;
      if (overlayHoveredRef.current || draggingRef.current !== null) return;
      visibleRef.current = false;
      setVisible(false);
      hoveredRef.current = null;
      setHovered(null);
    }, HIDE_DELAY_MS);
  }, []);

  const syncEditorPosition = useCallback(() => {
    const hud = hudRef.current;
    if (!hud) return;
    if (!isEditorRef.current) {
      hud.style.removeProperty('--hsb-vol-editor-left');
      hud.style.removeProperty('--hsb-vol-editor-bottom');
      return;
    }
    const wrap = document.querySelector<HTMLElement>('[data-testid="playfield-wrap"]');
    if (!wrap) return;
    const pos = computeEditorVolumeHudPosition(
      wrap.getBoundingClientRect(),
      { width: window.innerWidth, height: window.innerHeight },
      hud.offsetWidth || undefined,
    );
    if (!pos) return;
    hud.style.setProperty('--hsb-vol-editor-left', `${pos.left}px`);
    hud.style.setProperty('--hsb-vol-editor-bottom', `${pos.bottom}px`);
  }, []);

  const show = useCallback(() => {
    syncEditorPosition();
    if (!visibleRef.current) {
      visibleRef.current = true;
      setVisible(true);
    }
    scheduleHide();
  }, [scheduleHide, syncEditorPosition]);

  useEffect(() => {
    const hud = hudRef.current;
    if (!isEditor) {
      hud?.style.removeProperty('--hsb-vol-editor-left');
      hud?.style.removeProperty('--hsb-vol-editor-bottom');
      return;
    }
    let ro: ResizeObserver | null = null;
    let mo: MutationObserver | null = null;
    const attachWrapObserver = (wrap: HTMLElement) => {
      ro?.disconnect();
      ro = new ResizeObserver(syncEditorPosition);
      ro.observe(wrap);
      if (wrap.parentElement) ro.observe(wrap.parentElement);
      syncEditorPosition();
    };
    const existing = document.querySelector<HTMLElement>('[data-testid="playfield-wrap"]');
    if (existing) {
      attachWrapObserver(existing);
    } else {
      mo = new MutationObserver(() => {
        const nextWrap = document.querySelector<HTMLElement>('[data-testid="playfield-wrap"]');
        if (nextWrap) {
          attachWrapObserver(nextWrap);
          mo?.disconnect();
          mo = null;
        }
      });
      mo.observe(document.body, { childList: true, subtree: true });
    }
    window.addEventListener('resize', syncEditorPosition);
    return () => {
      ro?.disconnect();
      mo?.disconnect();
      window.removeEventListener('resize', syncEditorPosition);
      hud?.style.removeProperty('--hsb-vol-editor-left');
      hud?.style.removeProperty('--hsb-vol-editor-bottom');
    };
  }, [isEditor, syncEditorPosition]);

  useEffect(
    () => () => {
      if (hideTimerRef.current !== null) clearTimeout(hideTimerRef.current);
    },
    [],
  );

  const getChannelValue = useCallback((channel: VolumeChannel): number => {
    if (channel === 'master') return useStore.getState().volume;
    const snap = getEditorAudioSnapshot();
    return channel === 'music' ? snap.music : snap.effect;
  }, []);

  const setChannelValue = useCallback(
    (channel: VolumeChannel, value: number) => {
      const next = clamp01(value);
      if (channel === 'master') {
        if (useStore.getState().volume !== next) setMaster(next);
      } else if (channel === 'music') {
        setEditorMusicVolume(next, useStore.getState().volume);
      } else {
        setEditorEffectVolume(next, useStore.getState().volume);
      }
    },
    [setMaster],
  );

  const adjustChannel = useCallback(
    (channel: VolumeChannel, amount: number, precise: boolean) => {
      if (!adjustersRef.current) {
        adjustersRef.current = {
          master: new VolumeAdjuster(),
          music: new VolumeAdjuster(),
          effect: new VolumeAdjuster(),
        };
      }
      const cur = getChannelValue(channel);
      const next = adjustersRef.current[channel].adjust(cur, amount, precise);
      if (next !== cur) setChannelValue(channel, next);
    },
    [getChannelValue, setChannelValue],
  );

  const toggleMute = useCallback(
    (channel: VolumeChannel) => {
      const cur = getChannelValue(channel);
      if (cur > 0) {
        lastNonZeroRef.current[channel] = cur;
        setChannelValue(channel, 0);
      } else {
        setChannelValue(channel, lastNonZeroRef.current[channel] || 0.8);
      }
      show();
    },
    [getChannelValue, setChannelValue, show],
  );

  // 全局 bubble 阶段滚轮监听：任意页面 Alt+滚轮呼出并同步调整主音量（放行已被时间轴画布消费的 Alt+滚轮缩放）；
  // 弹出后悬停在任意胶囊上可直接滚轮。
  useEffect(() => {
    const onWheel = (e: WheelEvent) => {
      if (e.defaultPrevented) return;
      const isAltOnly = e.altKey && !e.ctrlKey && !e.shiftKey && !e.metaKey;
      if (!isAltOnly && !visibleRef.current) return;
      if (document.querySelector(TUTORIAL_ACTIVE_SELECTOR)) return;
      const pill = (e.target as Element | null)?.closest?.('[data-volume-channel]');
      const overChannel = (pill?.getAttribute('data-volume-channel') as VolumeChannel | null) ?? null;
      const { amount, precise } = wheelToAmount(e);

      // 显示中悬停在某条音量胶囊上：直接滚轮调该条（无需 Alt）
      if (overChannel && visibleRef.current) {
        if (!isEditorRef.current && overChannel !== 'master') return;
        e.preventDefault();
        e.stopPropagation();
        if (amount !== 0) adjustChannel(overChannel, amount, precise);
        show();
        return;
      }

      // 仅认纯 Alt+滚轮（不与 Ctrl/Shift/Meta 冲突）；物件模式下鼠标严格位于 512×384 边框内部时让位给固定间距（DS）倍率调节
      if (!isAltOnly) return;
      const objectsPlayfieldWrap = isEditorRef.current
        ? (e.target as Element | null)?.closest?.('[data-playfield-edit-mode="objects"]') ?? null
        : null;
      if (objectsPlayfieldWrap && isClientPointInPlayfieldInnerRect(objectsPlayfieldWrap, e.clientX, e.clientY)) return;
      if (amount === 0) return;

      e.preventDefault();
      e.stopPropagation();
      altWheelUsedRef.current = true;
      const target: VolumeChannel =
        visibleRef.current && hoveredRef.current && (isEditorRef.current || hoveredRef.current === 'master')
          ? hoveredRef.current
          : 'master';
      adjustChannel(target, amount, precise);
      show();
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Alt' && !e.repeat) altWheelUsedRef.current = false;
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.key === 'Alt' && altWheelUsedRef.current) {
        e.preventDefault();
        altWheelUsedRef.current = false;
      }
    };

    window.addEventListener('wheel', onWheel, { passive: false });
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    return () => {
      window.removeEventListener('wheel', onWheel);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
    };
  }, [adjustChannel, show]);

  const setFromTrackPointer = (channel: VolumeChannel, el: HTMLElement, clientX: number) => {
    const r = el.getBoundingClientRect();
    if (r.width <= 0) return;
    setChannelValue(channel, (clientX - r.left) / r.width);
    show();
  };

  const handleTrackPointerDown = (channel: VolumeChannel) => (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const el = e.currentTarget;
    el.setPointerCapture(e.pointerId);
    draggingRef.current = channel;
    setDragging(channel);
    setFromTrackPointer(channel, el, e.clientX);
  };

  const handleTrackPointerMove = (channel: VolumeChannel) => (e: React.PointerEvent<HTMLDivElement>) => {
    if (draggingRef.current !== channel) return;
    setFromTrackPointer(channel, e.currentTarget, e.clientX);
  };

  const handleTrackPointerUp = (channel: VolumeChannel) => (e: React.PointerEvent<HTMLDivElement>) => {
    if (draggingRef.current !== channel) return;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    draggingRef.current = null;
    setDragging(null);
    scheduleHide();
  };

  const showTransport = allowBackgroundTransport && !isEditor && editorAudio.hasTrack;
  const MasterIcon = master <= 0 ? VolumeX : master < 0.45 ? Volume1 : Volume2;

  const renderSliderPill = (
    channel: VolumeChannel,
    value: number,
    icon: React.ReactNode,
    ariaLabel: string,
    compact: boolean,
  ) => {
    const pct = Math.round(value * 100);
    const active = hovered === channel || dragging === channel;
    return (
      <div
        className={`hsb-vol-pill ${compact ? 'is-sub' : 'is-master'} is-${channel}${active ? ' is-active' : ''}${value <= 0 ? ' is-muted' : ''}`}
        data-volume-channel={channel}
        data-testid={`volume-pill-${channel}`}
        onPointerEnter={() => {
          hoveredRef.current = channel;
          setHovered(channel);
          scheduleHide();
        }}
        onPointerLeave={() => {
          if (hoveredRef.current === channel) {
            hoveredRef.current = null;
            setHovered(null);
          }
        }}
      >
        {!compact && showTransport && (
          <>
            <button
              type="button"
              className={`hsb-vol-transport-btn${editorAudio.playing ? ' is-playing' : ''}`}
              aria-label={editorAudio.playing ? '暂停编辑器音乐' : '播放编辑器音乐'}
              title={editorAudio.playing ? '暂停编辑器音乐' : '继续播放编辑器音乐'}
              data-testid="volume-hud-transport"
              onClick={(e) => {
                e.stopPropagation();
                toggleEditorPlayback();
                show();
              }}
            >
              {editorAudio.playing ? <Pause size={14} /> : <Play size={14} className="hsb-vol-play-icon" />}
            </button>
            <span className="hsb-vol-divider" aria-hidden="true" />
          </>
        )}
        <button
          type="button"
          className="hsb-vol-icon-btn"
          aria-label={value > 0 ? `静音${ariaLabel}` : `取消静音${ariaLabel}`}
          title={ariaLabel}
          onClick={(e) => {
            e.stopPropagation();
            toggleMute(channel);
          }}
        >
          {icon}
        </button>
        <div
          className="hsb-vol-track-hit"
          role="slider"
          tabIndex={visible ? 0 : -1}
          aria-label={ariaLabel}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={pct}
          onPointerDown={handleTrackPointerDown(channel)}
          onPointerMove={handleTrackPointerMove(channel)}
          onPointerUp={handleTrackPointerUp(channel)}
          onPointerCancel={handleTrackPointerUp(channel)}
          onKeyDown={(e) => {
            if (e.key === 'ArrowRight' || e.key === 'ArrowUp') {
              e.preventDefault();
              setChannelValue(channel, value + 0.05);
              show();
            } else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') {
              e.preventDefault();
              setChannelValue(channel, value - 0.05);
              show();
            }
          }}
        >
          <div className="hsb-vol-track">
            <div className="hsb-vol-fill" style={{ width: `${pct}%` }} />
            <div className="hsb-vol-thumb" style={{ left: `${pct}%` }} />
          </div>
        </div>
      </div>
    );
  };

  return (
    <div
      ref={hudRef}
      className={`hsb-vol-hud${visible ? ' is-visible' : ''}${isEditor ? ' is-editor' : ''}`}
      data-testid="global-volume-hud"
      data-visible={visible}
      aria-hidden={!visible}
      inert={!visible}
      onPointerEnter={() => {
        overlayHoveredRef.current = true;
        scheduleHide();
      }}
      onPointerLeave={() => {
        overlayHoveredRef.current = false;
        hoveredRef.current = null;
        setHovered(null);
        scheduleHide();
      }}
      onPointerMove={() => scheduleHide()}
    >
      {isEditor && (
        <div className="hsb-vol-sub-row" data-testid="volume-hud-sub-row">
          {renderSliderPill('music', editorAudio.music, <Music2 size={14} />, '音乐音量', true)}
          {renderSliderPill('effect', editorAudio.effect, <Drum size={14} />, '音效音量', true)}
        </div>
      )}
      {renderSliderPill('master', master, <MasterIcon size={15} />, '主音量', false)}
    </div>
  );
}

export default GlobalVolumeHud;

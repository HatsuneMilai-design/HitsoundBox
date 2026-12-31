// 编辑区 Alt+滚轮音量条（2026-10-08，ppy lazer VolumeOverlay 逻辑）：编辑区右下角的扁平卡片，
// 三行「音量楔」——主音量（粉，最大）/ 音效（蓝）/ 音乐（紫），20 根由矮到高的竖条按音量点亮
// （经典音量图标的楔形，纯色无阴影 / 模糊 / 动画，显隐即时——2026-10-08 用户定扁平化）。
// 逻辑见 volumeModel.ts（纯函数，有单测）：隐藏时 Alt+滚轮第一格只弹出；显示中调整悬停的行，没悬停 = 主音量；
// 显示中在行上直接滚轮（无需 Alt）也调该行；按住音量楔拖动 = 按横向位置设值；1s 无操作且未悬停收起。
// 状态全在本组件内（不进编辑器根组件 state）；EditorView 根滚轮监听经 apiRef 先问本组件要不要消费。
// 性能：每条音量只在自己变化时写音频链；本机持久化防抖 300ms（卸载时立即落盘）。

import { useEffect, useImperativeHandle, useRef, useState, type RefObject } from 'react';
import { Drum, Music2, Volume2, VolumeX, X, type LucideIcon } from 'lucide-react';
import { setMasterBusVolume } from '../audio/outputBus';
import { useDeviceAdaptation } from '../../lib/useDeviceAdaptation';
import {
  VOLUME_OVERLAY_HIDE_MS,
  VolumeAdjuster,
  altWheelTarget,
  loadVolumes,
  saveVolumes,
  wheelToAmount,
  type VolumeChannel,
  type Volumes,
} from './volumeModel';
import './VolumeControl.css';

export interface VolumeControlApi {
  /** 根滚轮监听先调用：返回 true = 已作为音量调整消费（调用方 preventDefault，不再调时间）。 */
  handleWheel(e: WheelEvent, inCentralArea: boolean): boolean;
}

interface ChannelStyle {
  id: VolumeChannel;
  label: string;
  icon: LucideIcon;
  color: string;
  /** 音量楔最高竖条高度（px；主音量更大）。 */
  maxBar: number;
}

/** 自上而下：主音量（最大）/ 音效 / 音乐。 */
const CHANNELS: ChannelStyle[] = [
  { id: 'master', label: '主音量', icon: Volume2, color: '#ff66ab', maxBar: 26 },
  { id: 'effect', label: '音效', icon: Drum, color: '#58c1ff', maxBar: 18 },
  { id: 'music', label: '音乐', icon: Music2, color: '#a78bfa', maxBar: 18 },
];

/** 音量楔竖条数（每根 = 5%）。 */
const WEDGE_BARS = 20;
const SAVE_DEBOUNCE_MS = 300;

function safeStorage(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

const NULL_STORAGE = { getItem: () => null, setItem: () => {} };

export function VolumeControl(props: {
  apiRef: RefObject<VolumeControlApi | null>;
  /** 音效音量 → 样本总线（hitsound / 循环声道 / 试听）。 */
  applyEffect: (volume: number) => void;
  /** 音乐音量 → 歌曲轨增益。 */
  applyMusic: (volume: number) => void;
}) {
  const deviceAdaptation = useDeviceAdaptation();
  const [volumes, setVolumesState] = useState<Volumes>(() => loadVolumes(safeStorage() ?? NULL_STORAGE));
  /**
   * 最新音量（事件处理里同步读写）。VolumeAdjuster 有状态（加速 / 细粒度累计），必须在事件处理里
   * 算好新值再 setState——放进 setState 更新函数会被 StrictMode 双调用，加速状态走两步。
   */
  const volumesRef = useRef(volumes);
  const setVolumes = (next: Volumes) => {
    volumesRef.current = next;
    setVolumesState(next);
  };
  const [visible, setVisible] = useState(false);
  const [hovered, setHovered] = useState<VolumeChannel | null>(null);

  const visibleRef = useRef(false);
  const hoveredRef = useRef<VolumeChannel | null>(null);
  const overlayHoveredRef = useRef(false);
  const overlayRef = useRef<HTMLDivElement>(null);
  const pinnedRef = useRef(false);
  const hideTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const adjustersRef = useRef<Record<VolumeChannel, VolumeAdjuster> | null>(null);
  const altWheelUsedRef = useRef(false);
  const dragRef = useRef<{ channel: VolumeChannel; el: HTMLElement } | null>(null);

  // 音量 → 音频链：每条只在自己变化时写（调一条不碰另外两条）。
  const { applyEffect, applyMusic } = props;
  useEffect(() => setMasterBusVolume(volumes.master), [volumes.master]);
  useEffect(() => applyEffect(volumes.effect), [volumes.effect, applyEffect]);
  useEffect(() => applyMusic(volumes.music), [volumes.music, applyMusic]);
  // 本机持久化：防抖 300ms；卸载时立即落盘。
  useEffect(() => {
    const id = setTimeout(() => saveVolumes(safeStorage() ?? NULL_STORAGE, volumes), SAVE_DEBOUNCE_MS);
    return () => clearTimeout(id);
  }, [volumes]);
  useEffect(
    () => () => {
      saveVolumes(safeStorage() ?? NULL_STORAGE, volumesRef.current);
      if (hideTimerRef.current) clearTimeout(hideTimerRef.current);
    },
    [],
  );

  // lazer schedulePopOut：最后一次操作后 1s，若未悬停在音量卡片上则收起。
  const scheduleHide = () => {
    if (hideTimerRef.current) clearTimeout(hideTimerRef.current);
    hideTimerRef.current = setTimeout(() => {
      hideTimerRef.current = null;
      if (overlayHoveredRef.current || (deviceAdaptation && (pinnedRef.current || dragRef.current || overlayRef.current?.contains(document.activeElement)))) return;
      visibleRef.current = false;
      setVisible(false);
      hoveredRef.current = null;
      setHovered(null);
    }, VOLUME_OVERLAY_HIDE_MS);
  };

  const show = () => {
    if (!visibleRef.current) {
      visibleRef.current = true;
      setVisible(true);
    }
    scheduleHide();
  };

  const close = () => {
    if (hideTimerRef.current) clearTimeout(hideTimerRef.current);
    pinnedRef.current = false;
    overlayHoveredRef.current = false;
    visibleRef.current = false;
    setVisible(false);
    hoveredRef.current = null;
    setHovered(null);
  };

  const adjuster = (channel: VolumeChannel) => {
    if (!adjustersRef.current) {
      adjustersRef.current = { master: new VolumeAdjuster(), effect: new VolumeAdjuster(), music: new VolumeAdjuster() };
    }
    return adjustersRef.current[channel];
  };

  const adjust = (channel: VolumeChannel, amount: number, precise: boolean) => {
    const cur = volumesRef.current;
    const next = adjuster(channel).adjust(cur[channel], amount, precise);
    if (next !== cur[channel]) setVolumes({ ...cur, [channel]: next });
  };

  const setValue = (channel: VolumeChannel, value: number) => {
    const v = +Math.min(1, Math.max(0, Math.round(value * 100) / 100)).toFixed(2);
    const cur = volumesRef.current;
    if (cur[channel] !== v) setVolumes({ ...cur, [channel]: v });
    show();
  };

  const hover = (channel: VolumeChannel | null) => {
    if (hoveredRef.current === channel) return;
    hoveredRef.current = channel;
    setHovered(channel);
  };

  // 对外 API（每次渲染刷新闭包；只读 ref，不依赖渲染期状态）。
  useImperativeHandle(props.apiRef, () => ({
    handleWheel(e: WheelEvent, inCentralArea: boolean) {
      const row = (e.target as Element | null)?.closest?.('[data-volume-channel]');
      const overRow = (row?.getAttribute('data-volume-channel') as VolumeChannel | null) ?? null;
      const { amount, precise } = wheelToAmount(e);
      // lazer VolumeMeter.OnScroll：音量条显示中，在条上直接滚轮就调该条（不需要 Alt）。
      if (overRow && visibleRef.current) {
        if (amount !== 0) adjust(overRow, amount, precise);
        show();
        return true;
      }
      // lazer ScrollAdjustsVolume(requireAltPressed)：只认 Alt（Ctrl / Shift / Meta 同按不算）。
      if (!e.altKey || e.ctrlKey || e.shiftKey || e.metaKey) return false;
      if (!inCentralArea && !overRow) return false;
      if (amount === 0) return false;
      altWheelUsedRef.current = true;
      const decision = altWheelTarget(visibleRef.current, hoveredRef.current);
      if (decision.adjust) adjust(decision.adjust, amount, precise);
      show();
      return true;
    },
  }));

  // Alt+滚轮后松开 Alt：阻止浏览器把「单按 Alt」当作菜单键（Firefox 菜单栏 / Chrome 菜单焦点）。
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Alt' && !e.repeat) altWheelUsedRef.current = false;
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.key === 'Alt' && altWheelUsedRef.current) {
        e.preventDefault();
        altWheelUsedRef.current = false;
      }
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
    };
  }, []);

  const valueFromPointer = (el: HTMLElement, clientX: number) => {
    const r = el.getBoundingClientRect();
    return (clientX - r.left) / r.width;
  };

  const active: VolumeChannel = hovered ?? 'master';

  return (
    <>
    {deviceAdaptation && !visible && <button
      type="button"
      className="editor-volume-trigger absolute bottom-2 right-2 z-20 h-11 w-11 cursor-pointer items-center justify-center rounded-lg border border-[#2b2842] bg-[#11101d] text-zinc-300 hover:text-white"
      aria-label="调整音量"
      aria-expanded={false}
      aria-controls="editor-volume-overlay"
      title="调整音量"
      data-testid="volume-toggle"
      onClick={() => { pinnedRef.current = true; show(); }}
    ><Volume2 size={18} /></button>}
    <div
      ref={overlayRef}
      id="editor-volume-overlay"
      className={`${deviceAdaptation ? 'editor-volume-overlay ' : ''}absolute bottom-4 right-4 z-30 w-[300px] select-none rounded-2xl border border-[#2b2842] bg-[#11101d] p-2 ${
        visible ? '' : 'hidden'
      }`}
      data-testid="volume-overlay"
      data-visible={visible}
      data-wheel-scroll={deviceAdaptation || undefined}
      role={deviceAdaptation ? 'group' : undefined}
      aria-label={deviceAdaptation ? '音量' : undefined}
      onKeyDown={deviceAdaptation ? (e) => {
        if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); }
      } : undefined}
      onBlur={deviceAdaptation ? () => scheduleHide() : undefined}
      onPointerEnter={() => {
        overlayHoveredRef.current = true;
        scheduleHide();
      }}
      onPointerLeave={() => {
        overlayHoveredRef.current = false;
        hover(null);
        scheduleHide();
      }}
      onPointerMove={() => scheduleHide()}
    >
      {deviceAdaptation && <div className="flex justify-end">
        <button type="button" className="flex h-8 w-8 cursor-pointer items-center justify-center rounded text-zinc-400 hover:bg-[#28243c] hover:text-zinc-100" aria-label="关闭音量" data-testid="volume-close" onClick={close}><X size={14} /></button>
      </div>}
      {CHANNELS.map((c) => {
        const v = volumes[c.id];
        const pct = Math.round(v * 100);
        const lit = Math.round(v * WEDGE_BARS);
        const isActive = active === c.id;
        const Icon = v === 0 ? VolumeX : c.icon;
        return (
          <div
            key={c.id}
            className={`relative flex items-center gap-3 rounded-xl py-2 pl-4 pr-3 ${isActive ? 'bg-[#1e1a31]' : ''}`}
            data-volume-channel={c.id}
            data-testid={`volume-bar-${c.id}`}
            data-active={isActive}
            onPointerEnter={() => hover(c.id)}
            onPointerLeave={() => {
              // 用户规则：离开这一行（哪怕还在卡片里）= 回到主音量（lazer 是保持最后悬停的条）。
              if (dragRef.current?.channel !== c.id) hover(null);
            }}
          >
            {/* 当前目标：左侧色条 */}
            {isActive && <div className="absolute inset-y-2 left-1 w-1 rounded-full" style={{ background: c.color }} />}
            <div
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg"
              style={{ background: isActive ? c.color : '#28243c', color: isActive ? '#11101d' : c.color }}
            >
              <Icon size={16} strokeWidth={2.4} />
            </div>
            <div className="min-w-0 flex-1">
              <div className="mb-1 text-[11px] font-semibold" style={{ color: isActive ? c.color : '#a39ebf' }}>
                {c.label}
              </div>
              <div
                role="slider"
                aria-label={c.label}
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={pct}
                tabIndex={deviceAdaptation ? 0 : undefined}
                className={deviceAdaptation ? 'editor-volume-slider flex cursor-ew-resize items-end gap-[2px] rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#ff66ab]' : 'flex cursor-ew-resize items-end gap-[2px]'}
                style={{ height: c.maxBar }}
                onPointerDown={(e) => {
                  const el = e.currentTarget;
                  el.setPointerCapture(e.pointerId);
                  dragRef.current = { channel: c.id, el };
                  setValue(c.id, valueFromPointer(el, e.clientX));
                }}
                onPointerMove={(e) => {
                  const d = dragRef.current;
                  if (d && d.channel === c.id) setValue(c.id, valueFromPointer(d.el, e.clientX));
                }}
                onPointerUp={() => {
                  dragRef.current = null;
                  if (deviceAdaptation) scheduleHide();
                }}
                onPointerCancel={() => { dragRef.current = null; if (deviceAdaptation) scheduleHide(); }}
                onLostPointerCapture={() => { dragRef.current = null; if (deviceAdaptation) scheduleHide(); }}
                onKeyDown={deviceAdaptation ? (e) => {
                  const current = volumesRef.current[c.id];
                  const next = e.key === 'Home' ? 0 : e.key === 'End' ? 1
                    : e.key === 'ArrowRight' || e.key === 'ArrowUp' ? current + 0.01
                    : e.key === 'ArrowLeft' || e.key === 'ArrowDown' ? current - 0.01
                    : e.key === 'PageUp' ? current + 0.1 : e.key === 'PageDown' ? current - 0.1 : null;
                  if (next === null) return;
                  e.preventDefault(); e.stopPropagation(); setValue(c.id, next);
                } : undefined}
              >
                {Array.from({ length: WEDGE_BARS }, (_, i) => (
                  <div
                    key={i}
                    className="flex-1 rounded-[1px]"
                    style={{
                      height: `${((i + 1) / WEDGE_BARS) * 100}%`,
                      minHeight: 3,
                      background: i < lit ? c.color : '#2b2842',
                    }}
                  />
                ))}
              </div>
            </div>
            <div
              className="w-12 shrink-0 text-right font-mono text-[20px] font-bold tabular-nums leading-none"
              style={{ color: isActive ? c.color : '#e5e3f0' }}
              data-testid={`volume-value-${c.id}`}
            >
              {pct}
              <span className="text-[11px] font-semibold text-zinc-500">%</span>
            </div>
          </div>
        );
      })}
    </div>
    </>
  );
}

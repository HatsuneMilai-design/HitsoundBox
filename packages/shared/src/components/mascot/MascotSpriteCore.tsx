import { useEffect } from 'react';
import { resolveMascotFrame, type MascotFrame } from './mascotLines';
import type { MascotMood } from './mascotTypes';

export interface MascotSpriteProps {
  speaking: boolean;
  mood: MascotMood;
  blinking?: boolean;
  loading?: boolean;
  holdExpression?: boolean;
  showSweat?: boolean;
  dragging?: boolean;
  liftedGlance?: boolean;
}

export interface MascotSpriteCoreProps extends MascotSpriteProps {
  assets: Record<MascotFrame, string>;
}

const FRAME_KEYS: readonly MascotFrame[] = [
  'closed',
  'talk',
  'happy',
  'side',
  'blink',
  'lifted-idle',
  'lifted-side',
  'lifted-talk',
  'lifted-blink',
];

/**
 * 看板娘「十云」立绘渲染器（双端共享核心）：
 * - 9 帧同尺寸预解码并硬切 visibility（零 opacity 渐变），消除切帧与眨眼残影。
 * - 独立冷汗水滴 SVG 与开心星光图层使用平滑渐显渐退，害羞仅通过斜视立绘与台词表达。
 */
export function MascotSpriteCore({
  assets,
  speaking,
  mood,
  blinking = false,
  loading = false,
  holdExpression = false,
  showSweat = false,
  dragging = false,
  liftedGlance = false,
}: MascotSpriteCoreProps) {
  const activeFrame = resolveMascotFrame({
    speaking,
    mood,
    blinking,
    loading,
    holdExpression,
    dragging,
    liftedGlance,
  });

  const sweatVisible = Boolean(showSweat || ((speaking || holdExpression) && mood === 'speechless'));
  const sparkleVisible = !dragging && (speaking || holdExpression) && mood === 'happy';

  useEffect(() => {
    if (typeof Image === 'undefined') return;
    for (const key of FRAME_KEYS) {
      const src = assets[key];
      if (!src) continue;
      const img = new Image();
      img.src = src;
      if (typeof img.decode === 'function') {
        void img.decode().catch(() => {});
      }
    }
  }, [assets]);

  return (
    <span className="hsb-mascot-sprite-frame" data-active-frame={activeFrame}>
      {FRAME_KEYS.map((key) => {
        const active = key === activeFrame;
        return (
          <img
            key={key}
            src={assets[key]}
            alt={active ? '看板娘 十云' : ''}
            aria-hidden={!active}
            draggable={false}
            data-frame={key}
            data-active={active ? 'true' : 'false'}
            className="hsb-mascot-sprite-img"
            style={{ visibility: active ? 'visible' : 'hidden' }}
          />
        );
      })}

      <span
        className={`hsb-mascot-sparkle${sparkleVisible ? ' is-visible' : ''}`}
        aria-hidden="true"
        data-testid="mascot-sparkle"
      >
        ✦
      </span>

      <svg
        viewBox="0 0 36 46"
        className={`hsb-mascot-sweat-drop${sweatVisible ? ' is-visible' : ''}`}
        aria-hidden="true"
        data-testid="mascot-sweat-drop"
      >
        <defs>
          <linearGradient id="hsbMascotSweatGrad" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#effaff" />
            <stop offset="52%" stopColor="#a9e7ff" />
            <stop offset="100%" stopColor="#5cc8ff" />
          </linearGradient>
        </defs>
        <path
          d="M18 3 C18 3 31 19.5 31 29 C31 36.7 25.2 42.5 18 42.5 C10.8 42.5 5 36.7 5 29 C5 19.5 18 3 18 3 Z"
          fill="url(#hsbMascotSweatGrad)"
          stroke="#281930"
          strokeWidth="2.8"
          strokeLinejoin="round"
        />
        <path
          d="M13.5 23 C12 26 11.8 29.8 13.4 33"
          fill="none"
          stroke="#ffffff"
          strokeWidth="2.4"
          strokeLinecap="round"
          opacity="0.92"
        />
        <circle cx="15" cy="19.2" r="1.4" fill="#ffffff" opacity="0.92" />
      </svg>
    </span>
  );
}

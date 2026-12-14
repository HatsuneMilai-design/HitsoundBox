import { useEffect } from 'react';
import type { MascotMood } from '@/lib/api';
import quClosed from '@/assets/mascot/qu-closed.webp';
import quTalk from '@/assets/mascot/qu-talk.webp';
import quHappy from '@/assets/mascot/qu-happy.webp';
import quSide from '@/assets/mascot/qu-side.webp';
import quBlink from '@/assets/mascot/qu-blink.webp';
import quLiftedIdle from '@/assets/mascot/qu-lifted-idle.webp';
import quLiftedSide from '@/assets/mascot/qu-lifted-side.webp';
import quLiftedTalk from '@/assets/mascot/qu-lifted-talk.webp';
import quLiftedBlink from '@/assets/mascot/qu-lifted-blink.webp';
import { resolveMascotFrame, type MascotFrame } from './mascotLines';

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

const FRAMES: readonly { key: MascotFrame; src: string }[] = [
  { key: 'closed', src: quClosed },
  { key: 'talk', src: quTalk },
  { key: 'happy', src: quHappy },
  { key: 'side', src: quSide },
  { key: 'blink', src: quBlink },
  { key: 'lifted-idle', src: quLiftedIdle },
  { key: 'lifted-side', src: quLiftedSide },
  { key: 'lifted-talk', src: quLiftedTalk },
  { key: 'lifted-blink', src: quLiftedBlink },
];

/**
 * 看板娘「十云」立绘渲染器：
 * - 9 帧同尺寸预解码并硬切 visibility（零 opacity 渐变），消除交替口型与眨眼残影。
 * - 独立冷汗水滴 SVG 与开心星光图层使用平滑渐显渐退，害羞仅通过斜视立绘与台词表达。
 */
export function MascotSprite({
  speaking,
  mood,
  blinking = false,
  loading = false,
  holdExpression = false,
  showSweat = false,
  dragging = false,
  liftedGlance = false,
}: MascotSpriteProps) {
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
    for (const frame of FRAMES) {
      const img = new Image();
      img.src = frame.src;
      if (typeof img.decode === 'function') {
        void img.decode().catch(() => {});
      }
    }
  }, []);

  return (
    <span className="hsb-mascot-sprite-frame" data-active-frame={activeFrame}>
      {FRAMES.map((frame) => {
        const active = frame.key === activeFrame;
        return (
          <img
            key={frame.key}
            src={frame.src}
            alt={active ? '看板娘 十云' : ''}
            aria-hidden={!active}
            draggable={false}
            data-frame={frame.key}
            data-active={active ? 'true' : 'false'}
            className="hsb-mascot-sprite-img"
            style={{ visibility: active ? 'visible' : 'hidden' }}
          />
        );
      })}

      {/* 开心小星光 */}
      <span
        className={`hsb-mascot-sparkle${sparkleVisible ? ' is-visible' : ''}`}
        aria-hidden="true"
        data-testid="mascot-sparkle"
      >
        ✦
      </span>

      {/* 独立流汗水滴：冷汗/无语时渐显于人物头上左侧，随后渐退消失 */}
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

// 引导演示光标（2026-10-11）：盖在引导遮罩之上（z 高于 Tutorial 的 9999），不接收指针，循环播放。
// - drag：在音效库里按住一条音效，拖到编辑区中间松开（谱面音效组）；
// - right-click：移到物件上右键单击（右键快速加音效）；
// - right-box：按住右键从一角拖到对角，拉出粉色框（右键框选快速加音效）。
// 起止点由 EditorView 按当时界面的实际位置给出（right-click 的终点是画面上的一个真实物件）。

import type { CSSProperties } from 'react';
import { createPortal } from 'react-dom';

export type TutorialCursorVariant = 'drag' | 'right-click' | 'right-box';

export interface TutorialCursorDemoProps {
  variant: TutorialCursorVariant;
  from: { x: number; y: number };
  to: { x: number; y: number };
}

export function TutorialCursorDemo({ variant, from, to }: TutorialCursorDemoProps) {
  const vars = {
    '--fx': `${from.x}px`,
    '--fy': `${from.y}px`,
    '--tx': `${to.x}px`,
    '--ty': `${to.y}px`,
  } as CSSProperties;
  const rightClick = variant === 'right-click';
  return createPortal(
    <div className="pointer-events-none fixed inset-0 z-[10000]" style={vars} data-testid="tutorial-cursor-demo" data-variant={variant} aria-hidden>
      {variant === 'right-box' && (
        <div
          className="tutorial-box-grow absolute rounded-sm border-2 border-[#ff66ab] bg-[#ff66ab]/15"
          style={{
            left: Math.min(from.x, to.x),
            top: Math.min(from.y, to.y),
            width: Math.abs(to.x - from.x),
            height: Math.abs(to.y - from.y),
            transformOrigin: `${from.x <= to.x ? 'left' : 'right'} ${from.y <= to.y ? 'top' : 'bottom'}`,
          }}
        />
      )}
      {variant !== 'right-box' && (
        <div className={`${rightClick ? 'tutorial-rc-ripple' : 'tutorial-drag-drop'} absolute left-0 top-0 h-14 w-14 rounded-full border-2 border-[#ff66ab]`} />
      )}
      <div className={`${rightClick ? 'tutorial-rc-move' : 'tutorial-drag-move'} absolute left-0 top-0`}>
        <div
          className={`${rightClick ? 'tutorial-rc-badge' : 'tutorial-drag-chip'} absolute left-4 top-5 flex items-center gap-1.5 whitespace-nowrap rounded-md border border-[#ff66ab] bg-[#201e31] px-2 py-1 text-[12px] text-zinc-100 shadow-lg shadow-black/60`}
        >
          {variant === 'drag' ? (
            <>
              <span className="text-[#ff66ab]">♪</span>soft-hitclap
            </>
          ) : (
            <>
              <MouseRightIcon />
              右键
            </>
          )}
        </div>
        <svg className={`${rightClick ? 'tutorial-rc-press' : 'tutorial-drag-press'} relative`} width="22" height="26" viewBox="0 0 22 26">
          <path d="M2 2 L2 21 L7 16.5 L10.5 24 L14 22.5 L10.5 15 L17.5 15 Z" fill="#fff" stroke="#000" strokeWidth="1.5" strokeLinejoin="round" />
        </svg>
      </div>
    </div>,
    document.body,
  );
}

/** 鼠标图标，右键涂成粉色。 */
function MouseRightIcon() {
  return (
    <svg width="12" height="16" viewBox="0 0 12 16" aria-hidden>
      <rect x="0.75" y="0.75" width="10.5" height="14.5" rx="5.25" fill="none" stroke="#d5d2e8" strokeWidth="1.5" />
      <path d="M6 0.75 A5.25 5.25 0 0 1 11.25 6 V7 H6 Z" fill="#ff66ab" />
      <line x1="0.75" y1="7" x2="11.25" y2="7" stroke="#d5d2e8" strokeWidth="1.2" />
      <line x1="6" y1="0.75" x2="6" y2="7" stroke="#d5d2e8" strokeWidth="1.2" />
    </svg>
  );
}

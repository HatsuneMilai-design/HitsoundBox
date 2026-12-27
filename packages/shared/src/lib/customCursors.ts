// Shared osu!lazer-style pink/white SVG hardware cursors and global drag-cursor lock.

function buildUnifiedCursorPath(): string {
  const pts: [number, number][] = [
    [0.0, 0.0],
    [19.4, 14.6],
    [8.3, 14.6],
    [0.0, 23.4],
  ];
  const radii = [3.0, 4.0, 5.2, 3.5];

  interface CornerArc {
    pIn: [number, number];
    c1: [number, number];
    c2: [number, number];
    pOut: [number, number];
  }

  const arcs: CornerArc[] = [];
  for (let i = 0; i < 4; i++) {
    const prev = pts[(i + 3) % 4];
    const curr = pts[i];
    const next = pts[(i + 1) % 4];

    const vIn: [number, number] = [prev[0] - curr[0], prev[1] - curr[1]];
    const vOut: [number, number] = [next[0] - curr[0], next[1] - curr[1]];
    const lenIn = Math.hypot(vIn[0], vIn[1]);
    const lenOut = Math.hypot(vOut[0], vOut[1]);
    const uIn: [number, number] = [vIn[0] / lenIn, vIn[1] / lenIn];
    const uOut: [number, number] = [vOut[0] / lenOut, vOut[1] / lenOut];

    const cosTheta = Math.max(-0.9999, Math.min(0.9999, uIn[0] * uOut[0] + uIn[1] * uOut[1]));
    const theta = Math.acos(cosTheta);
    const tanHalf = Math.max(0.05, Math.tan(theta * 0.5));

    const maxDist = 0.46 * Math.min(lenIn, lenOut);
    const dist = Math.min(radii[i] / tanHalf, maxDist);
    const effRadius = dist * tanHalf;

    const sweep = Math.PI - theta;
    const kappa = (4 / 3) * Math.tan(sweep * 0.25);
    const ctrlLen = Math.min(dist, effRadius * kappa);

    const pIn: [number, number] = [curr[0] + uIn[0] * dist, curr[1] + uIn[1] * dist];
    const pOut: [number, number] = [curr[0] + uOut[0] * dist, curr[1] + uOut[1] * dist];
    const c1: [number, number] = [pIn[0] - uIn[0] * ctrlLen, pIn[1] - uIn[1] * ctrlLen];
    const c2: [number, number] = [pOut[0] - uOut[0] * ctrlLen, pOut[1] - uOut[1] * ctrlLen];
    arcs.push({ pIn, c1, c2, pOut });
  }

  const tx = -1.0;
  const ty = -2.35;
  const f = (n: number) => n.toFixed(2);
  let d = `M ${f(arcs[0].pIn[0] + tx)} ${f(arcs[0].pIn[1] + ty)}`;
  for (let i = 0; i < 4; i++) {
    const a = arcs[i];
    if (i > 0) d += ` L ${f(a.pIn[0] + tx)} ${f(a.pIn[1] + ty)}`;
    d += ` C ${f(a.c1[0] + tx)} ${f(a.c1[1] + ty)}, ${f(a.c2[0] + tx)} ${f(a.c2[1] + ty)}, ${f(a.pOut[0] + tx)} ${f(a.pOut[1] + ty)}`;
  }
  d += ' Z';
  return d;
}

const CURSOR_PATH = buildUnifiedCursorPath();

function svgDataUrl(svg: string, hotX: number, hotY: number, fallback: string): string {
  return `url("data:image/svg+xml,${encodeURIComponent(svg)}") ${hotX} ${hotY}, ${fallback}`;
}

export function buildHardwareCursorCssValue(
  stroke: string,
  scale: number,
  fallback: 'default' | 'pointer' = 'default',
): string {
  const transformAttr = scale === 1 ? '' : ` transform="scale(${scale})"`;
  const svg = [
    '<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="-4 -4 32 32">',
    '<defs>',
    '<linearGradient id="f" x1="0" y1="0" x2="0" y2="1">',
    '<stop offset="0%" stop-color="#ffffff"/>',
    '<stop offset="100%" stop-color="#fff5fa"/>',
    '</linearGradient>',
    '<filter id="s" x="-40%" y="-40%" width="180%" height="180%">',
    '<feDropShadow dx="0" dy="1.4" stdDeviation="1.4" flood-color="#0e0914" flood-opacity="0.55"/>',
    '</filter>',
    '</defs>',
    `<path d="${CURSOR_PATH}"${transformAttr} fill="url(#f)" stroke="${stroke}" stroke-width="1.55" stroke-linejoin="round" stroke-linecap="round" filter="url(#s)"/>`,
    '</svg>',
  ].join('');
  return svgDataUrl(svg, 4, 4, fallback);
}

const RESIZE_ARROW_PATH =
  'M 5.6 16 L 11.2 10.6 L 11.2 14.0 L 20.8 14.0 L 20.8 10.6 L 26.4 16 L 20.8 21.4 L 20.8 18.0 L 11.2 18.0 L 11.2 21.4 Z';

export function buildResizeCursorCssValue(
  angleDeg: number,
  active: boolean,
  fallback: 'ew-resize' | 'ns-resize' | 'nwse-resize' | 'nesw-resize',
): string {
  const stroke = active ? '#e84290' : '#ff66ab';
  const scale = active ? 0.92 : 1;
  const transforms: string[] = [];
  if (angleDeg !== 0 || scale !== 1) {
    transforms.push(`translate(16 16)`);
    if (angleDeg !== 0) transforms.push(`rotate(${angleDeg})`);
    if (scale !== 1) transforms.push(`scale(${scale})`);
    transforms.push(`translate(-16 -16)`);
  }
  const transformAttr = transforms.length > 0 ? ` transform="${transforms.join(' ')}"` : '';
  const svg = [
    '<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 32 32">',
    '<defs>',
    '<linearGradient id="f" x1="0" y1="0" x2="0" y2="1">',
    '<stop offset="0%" stop-color="#ffffff"/>',
    '<stop offset="100%" stop-color="#fff5fa"/>',
    '</linearGradient>',
    '<filter id="s" x="-40%" y="-40%" width="180%" height="180%">',
    '<feDropShadow dx="0" dy="1.2" stdDeviation="1.2" flood-color="#0e0914" flood-opacity="0.52"/>',
    '</filter>',
    '</defs>',
    `<path d="${RESIZE_ARROW_PATH}"${transformAttr} fill="url(#f)" stroke="${stroke}" stroke-width="1.45" stroke-linejoin="round" stroke-linecap="round" filter="url(#s)"/>`,
    '</svg>',
  ].join('');
  return svgDataUrl(svg, 16, 16, fallback);
}

const OPEN_HAND_PATH =
  'M 11.2 16.5 L 11.2 10.6 C 11.2 9.4 12.9 9.4 12.9 10.6 L 12.9 14.3 L 13.7 14.3 L 13.7 8.4 C 13.7 7.1 15.6 7.1 15.6 8.4 L 15.6 13.8 L 16.4 13.8 L 16.4 8.0 C 16.4 6.7 18.3 6.7 18.3 8.0 L 18.3 13.8 L 19.1 13.8 L 19.1 9.5 C 19.1 8.3 21.0 8.3 21.0 9.5 L 21.0 17.6 C 21.0 21.3 18.7 23.6 15.3 23.6 C 12.3 23.6 10.3 21.7 8.8 18.9 C 8.0 17.4 9.5 16.0 10.8 17.1 Z';

const CLOSED_HAND_PATH =
  'M 10.4 15.0 C 10.4 13.0 11.9 11.8 13.4 11.8 C 14.0 11.8 14.5 12.0 14.9 12.3 C 15.4 11.5 16.5 11.3 17.3 11.8 C 17.8 11.3 19.0 11.3 19.6 12.0 C 20.7 12.2 21.6 13.2 21.6 14.6 L 21.6 17.4 C 21.6 20.9 19.2 23.2 15.8 23.2 C 12.6 23.2 10.3 21.1 9.6 18.3 C 9.3 17.0 9.8 15.6 10.4 15.0 Z';

export function buildHandCursorCssValue(closed: boolean): string {
  const stroke = closed ? '#e84290' : '#ff66ab';
  const path = closed ? CLOSED_HAND_PATH : OPEN_HAND_PATH;
  const fallback = closed ? 'grabbing' : 'grab';
  const transformAttr = closed ? ' transform="translate(16 16) scale(0.94) translate(-16 -16)"' : '';
  const svg = [
    '<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 32 32">',
    '<defs>',
    '<linearGradient id="f" x1="0" y1="0" x2="0" y2="1">',
    '<stop offset="0%" stop-color="#ffffff"/>',
    '<stop offset="100%" stop-color="#fff5fa"/>',
    '</linearGradient>',
    '<filter id="s" x="-40%" y="-40%" width="180%" height="180%">',
    '<feDropShadow dx="0" dy="1.2" stdDeviation="1.2" flood-color="#0e0914" flood-opacity="0.52"/>',
    '</filter>',
    '</defs>',
    `<path d="${path}"${transformAttr} fill="url(#f)" stroke="${stroke}" stroke-width="1.45" stroke-linejoin="round" stroke-linecap="round" filter="url(#s)"/>`,
    '</svg>',
  ].join('');
  return svgDataUrl(svg, 16, 16, fallback);
}

const TEXT_BEAM_PATH =
  'M 10.6 6.2 L 21.4 6.2 L 21.4 9.4 L 18.8 9.4 Q 17.8 9.4 17.8 10.6 L 17.8 21.4 Q 17.8 22.6 18.8 22.6 L 21.4 22.6 L 21.4 25.8 L 10.6 25.8 L 10.6 22.6 L 13.2 22.6 Q 14.2 22.6 14.2 21.4 L 14.2 10.6 Q 14.2 9.4 13.2 9.4 L 10.6 9.4 Z';

export function buildTextCursorCssValue(active: boolean): string {
  const stroke = active ? '#e84290' : '#ff66ab';
  const transformAttr = active ? ' transform="translate(16 16) scale(0.92) translate(-16 -16)"' : '';
  const svg = [
    '<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 32 32">',
    '<defs>',
    '<linearGradient id="f" x1="0" y1="0" x2="0" y2="1">',
    '<stop offset="0%" stop-color="#ffffff"/>',
    '<stop offset="100%" stop-color="#fff5fa"/>',
    '</linearGradient>',
    '<filter id="s" x="-40%" y="-40%" width="180%" height="180%">',
    '<feDropShadow dx="0" dy="1.2" stdDeviation="1.2" flood-color="#0e0914" flood-opacity="0.52"/>',
    '</filter>',
    '</defs>',
    `<path d="${TEXT_BEAM_PATH}"${transformAttr} fill="url(#f)" stroke="${stroke}" stroke-width="1.45" stroke-linejoin="round" stroke-linecap="round" filter="url(#s)"/>`,
    '</svg>',
  ].join('');
  return svgDataUrl(svg, 16, 16, 'text');
}

export function buildRotateCursorCssValue(active: boolean): string {
  const stroke = active ? '#e84290' : '#ff66ab';
  const scale = active ? 0.92 : 1;
  const transformAttr = scale === 1 ? '' : ` transform="translate(16 16) scale(${scale}) translate(-16 -16)"`;
  const path =
    'M 8.9 17.7 L 8.4 11.7 L 10.0 13.8 A 9.8 9.8 0 0 1 22.0 13.8 L 23.6 11.7 L 23.1 17.7 L 18.2 18.7 L 19.8 16.6 A 6.2 6.2 0 0 0 12.2 16.6 L 13.8 18.7 Z';
  const svg = [
    '<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 32 32">',
    '<defs>',
    '<linearGradient id="f" x1="0" y1="0" x2="0" y2="1">',
    '<stop offset="0%" stop-color="#ffffff"/>',
    '<stop offset="100%" stop-color="#fff5fa"/>',
    '</linearGradient>',
    '<filter id="s" x="-40%" y="-40%" width="180%" height="180%">',
    '<feDropShadow dx="0" dy="1.2" stdDeviation="1.2" flood-color="#0e0914" flood-opacity="0.52"/>',
    '</filter>',
    '</defs>',
    `<path d="${path}"${transformAttr} fill="url(#f)" stroke="${stroke}" stroke-width="1.45" stroke-linejoin="round" stroke-linecap="round" filter="url(#s)"/>`,
    '</svg>',
  ].join('');
  return svgDataUrl(svg, 16, 16, active ? 'grabbing' : 'grab');
}

export const CUSTOM_CURSOR_VARS = {
  '--hsb-cursor-default': buildHardwareCursorCssValue('#ff66ab', 1, 'default'),
  '--hsb-cursor-hover': buildHardwareCursorCssValue('#ff86c0', 1.06, 'pointer'),
  '--hsb-cursor-pressed': buildHardwareCursorCssValue('#e84290', 0.86, 'default'),
  '--hsb-cursor-text': buildTextCursorCssValue(false),
  '--hsb-cursor-text-pressed': buildTextCursorCssValue(true),
  '--hsb-cursor-ew': buildResizeCursorCssValue(0, false, 'ew-resize'),
  '--hsb-cursor-ew-active': buildResizeCursorCssValue(0, true, 'ew-resize'),
  '--hsb-cursor-ns': buildResizeCursorCssValue(90, false, 'ns-resize'),
  '--hsb-cursor-ns-active': buildResizeCursorCssValue(90, true, 'ns-resize'),
  '--hsb-cursor-nwse': buildResizeCursorCssValue(45, false, 'nwse-resize'),
  '--hsb-cursor-nwse-active': buildResizeCursorCssValue(45, true, 'nwse-resize'),
  '--hsb-cursor-nesw': buildResizeCursorCssValue(-45, false, 'nesw-resize'),
  '--hsb-cursor-nesw-active': buildResizeCursorCssValue(-45, true, 'nesw-resize'),
  '--hsb-cursor-rotate': buildRotateCursorCssValue(false),
  '--hsb-cursor-rotate-active': buildRotateCursorCssValue(true),
  '--hsb-cursor-grab': buildHardwareCursorCssValue('#ff66ab', 1, 'default'),
  '--hsb-cursor-grabbing': buildHardwareCursorCssValue('#e84290', 0.86, 'default'),
} as const;

export function installCustomCursorVars(root?: HTMLElement | null): void {
  const target = root ?? (typeof document !== 'undefined' ? document.documentElement : null);
  if (!target) return;
  for (const [name, value] of Object.entries(CUSTOM_CURSOR_VARS)) {
    target.style.setProperty(name, value);
  }
}

export type DragCursorKind =
  | 'ew-resize'
  | 'ns-resize'
  | 'nwse-resize'
  | 'nesw-resize'
  | 'rotate'
  | 'grab'
  | 'grabbing';

export function normalizeDragCursorKind(cursor: string | null | undefined): DragCursorKind | null {
  switch (cursor) {
    case 'col-resize':
    case 'ew-resize':
      return 'ew-resize';
    case 'row-resize':
    case 'ns-resize':
      return 'ns-resize';
    case 'nwse-resize':
      return 'nwse-resize';
    case 'nesw-resize':
      return 'nesw-resize';
    case 'rotate':
      return 'rotate';
    case 'grab':
      return 'grab';
    case 'grabbing':
      return 'grabbing';
    default:
      return null;
  }
}

interface DragCursorEntry {
  id: number;
  kind: DragCursorKind;
  root: HTMLElement;
}

let nextDragTokenId = 1;
const activeDragStack: DragCursorEntry[] = [];

function syncDragCursorAttribute(root: HTMLElement): void {
  let top: DragCursorEntry | undefined;
  for (let i = activeDragStack.length - 1; i >= 0; i--) {
    if (activeDragStack[i].root === root) {
      top = activeDragStack[i];
      break;
    }
  }
  if (top) {
    root.dataset.hsbDragCursor = top.kind;
  } else {
    delete root.dataset.hsbDragCursor;
  }
}

export function acquireActiveDragCursor(cursor: string, root?: HTMLElement | null): () => void {
  const kind = normalizeDragCursorKind(cursor);
  const target = root ?? (typeof document !== 'undefined' ? document.documentElement : null);
  if (!kind || !target) return () => {};

  const id = nextDragTokenId++;
  activeDragStack.push({ id, kind, root: target });
  syncDragCursorAttribute(target);

  let released = false;
  return () => {
    if (released) return;
    released = true;
    const index = activeDragStack.findIndex((entry) => entry.id === id);
    if (index >= 0) {
      activeDragStack.splice(index, 1);
      syncDragCursorAttribute(target);
    }
  };
}

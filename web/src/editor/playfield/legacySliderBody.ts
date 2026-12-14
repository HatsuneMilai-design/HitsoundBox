// Software compatibility material for ppy/osu LegacySliderBody (77df204) and
// osu-framework SmoothPath/Path/sh_Path (f05a31a). Geometry remains the existing
// editor polyline. Binary16 distance and the RGBA8 lookup reproduce the public
// pipeline; Canvas/GPU rasterisation and final 8-bit blending can differ slightly.
import type { Vec2 } from '../objects/sliderPath';

export type BodyRgb = readonly [number, number, number];
export type BodyRgba = readonly [number, number, number, number];
export const LEGACY_BODY_SUPERSAMPLE = 2;
/** A single build needs one RGBA buffer, not a second full-size distance field. */
export const LEGACY_BODY_MAX_PIXELS = 4_000_000;
export const LEGACY_BODY_MAX_SIDE = 16_384;
export const LEGACY_BODY_MAX_SEGMENTS = 32_768;
export const LEGACY_BODY_MAX_WORK = 32_000_000;
export interface LegacyBodyDiagnostics {
  status?: 'ready' | 'invalid-input' | 'segment-limit' | 'image-limit' | 'work-limit' | 'outside-viewport';
  inputSegments?: number; uniqueSegments?: number; pixels?: number; workUnits?: number;
}
export interface LegacyBodyRasterOptions {
  clip?: { minX: number; minY: number; maxX: number; maxY: number };
  /** Physical samples per local osu! unit. LUT width still uses local radius. */
  density?: number;
}
const f = Math.fround;
const clamp = (value: number, min = 0, max = 1) => Math.max(min, Math.min(max, value));
const lerp = (a: number, b: number, t: number) => f(a + f(t * f(b - a)));
const pack = (value: number) => Math.trunc(clamp(f(f(value * 255) + .5), 0, 255));

/** Local PathRadius, not DPR or the screen transform, determines the texture. */
export function legacyBodyLut(radius: number, track: BodyRgb, border: BodyRgba): Uint8Array {
  const width = Math.trunc(Math.max(f(radius), 1)) * 2;
  if (!Number.isFinite(width) || width < 2 || width > LEGACY_BODY_MAX_SIDE) throw new RangeError('Invalid Legacy PathRadius');
  const result = new Uint8Array(width * 4);
  const colour = track.map(value => f(value / 255));
  const outer = colour.map(value => f(value * f(1 / f(1 + f(.1)))));
  const amount = f(f(.5) * f(.5)), innerScale = f(1 + f(f(.5) * amount));
  const inner = colour.map(value => Math.min(1, f(f(value * innerScale) + amount)));
  for (let i = 0; i < width; ++i) {
    const u = f(i / (width - 1));
    let r: number, g: number, b: number, alpha: number;
    if (u <= 5 / 64) {
      r = g = b = 0; alpha = lerp(0, f(.25), f(clamp(u / (5 / 64))));
    } else if (u <= .1875) {
      r = f(border[0] / 255); g = f(border[1] / 255); b = f(border[2] / 255); alpha = f(border[3]);
    } else {
      const t = f(clamp((u - .1875) / (1 - .1875)));
      r = lerp(outer[0], inner[0], t); g = lerp(outer[1], inner[1], t); b = lerp(outer[2], inner[2], t); alpha = f(.7);
    }
    alpha = f(alpha * Math.min(f(u / f(.02)), 1));
    const offset = i * 4;
    result[offset] = pack(r); result[offset + 1] = pack(g); result[offset + 2] = pack(b); result[offset + 3] = pack(alpha);
  }
  return result;
}

const float = new Float32Array(1), bits = new Uint32Array(float.buffer);
const positiveHalves = new Float32Array(0x3c01);
for (let i = 0; i < positiveHalves.length; ++i) positiveHalves[i] = i < 1024
  ? i * 2 ** -24 : (1 + (i & 1023) / 1024) * 2 ** ((i >>> 10) - 15);

/** R16Float storage: positive binary16, nearest with ties to even. */
export function legacyHalfDistance(value: number): number {
  if (!Number.isFinite(value)) return 0;
  float[0] = clamp(value);
  const word = bits[0], exponent = (word >>> 23) & 255, mantissa = word & 0x7fffff;
  if (exponent < 102) return 0;
  if (exponent < 113) {
    const shift = 126 - exponent, significand = mantissa | 0x800000;
    let half = significand >>> shift;
    const remainder = significand & ((1 << shift) - 1), middle = 1 << (shift - 1);
    if (remainder > middle || (remainder === middle && (half & 1))) half++;
    return positiveHalves[half];
  }
  let half = ((exponent - 112) << 10) | (mantissa >>> 13);
  const remainder = mantissa & 8191;
  if (remainder > 4096 || (remainder === 4096 && (half & 1))) half++;
  return positiveHalves[Math.min(half, 0x3c00)];
}

/** Straight 0..255 RGBA before framebuffer blend. No RGB premultiplication. */
export function sampleLegacyBodyLut(lut: Uint8Array, u: number): [number, number, number, number] {
  const half = legacyHalfDistance(u);
  if (half <= 0) return [0, 0, 0, 0];
  const width = lut.length / 4, x = half * width - .5, left = Math.floor(x), fraction = x - left;
  const a = clamp(left, 0, width - 1) * 4, b = clamp(left + 1, 0, width - 1) * 4;
  return [lut[a] + fraction * (lut[b] - lut[a]), lut[a + 1] + fraction * (lut[b + 1] - lut[a + 1]),
    lut[a + 2] + fraction * (lut[b + 2] - lut[a + 2]), lut[a + 3] + fraction * (lut[b + 3] - lut[a + 3])];
}

interface Segment { x: number; y: number; dx: number; dy: number; inverse: number; minX: number; minY: number; maxX: number; maxY: number }
interface Node { minX: number; minY: number; maxX: number; maxY: number; start: number; end: number; left: number; right: number }
const boxDistance = (x: number, y: number, box: Node) => {
  const dx = x < box.minX ? box.minX - x : x > box.maxX ? x - box.maxX : 0;
  const dy = y < box.minY ? box.minY - y : y > box.maxY ? y - box.maxY : 0;
  return dx * dx + dy * dy;
};

/** Balanced segment BVH. Exact AABB lower bounds only prune impossible winners. */
function distanceIndex(path: readonly Vec2[]) {
  const segments: Segment[] = [], unique = new Set<string>();
  for (let i = 1; i < path.length; ++i) {
    const a = path[i - 1], original = path[i], lengthSquared = (original.x - a.x) ** 2 + (original.y - a.y) ** 2;
    // The shader treats a near-zero segment as its start point; reverse those
    // only when truly nondegenerate. All other deduplication is lossless.
    const b = lengthSquared < .000001 ? a : original, dx = b.x - a.x, dy = b.y - a.y;
    const forward = a.x < b.x || (a.x === b.x && a.y <= b.y);
    const key = forward ? `${a.x}/${a.y}/${b.x}/${b.y}` : `${b.x}/${b.y}/${a.x}/${a.y}`;
    if (unique.has(key)) continue;
    unique.add(key);
    segments.push({ x: a.x, y: a.y, dx, dy, inverse: lengthSquared < .000001 ? 0 : 1 / lengthSquared,
      minX: Math.min(a.x, b.x), minY: Math.min(a.y, b.y), maxX: Math.max(a.x, b.x), maxY: Math.max(a.y, b.y) });
  }
  const nodes: Node[] = [];
  function build(start: number, end: number): number {
    const index = nodes.length, node: Node = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity, start, end, left: -1, right: -1 };
    nodes.push(node);
    for (let i = start; i < end; ++i) {
      const segment = segments[i]; node.minX = Math.min(node.minX, segment.minX); node.minY = Math.min(node.minY, segment.minY);
      node.maxX = Math.max(node.maxX, segment.maxX); node.maxY = Math.max(node.maxY, segment.maxY);
    }
    if (end - start > 4) {
      const horizontal = node.maxX - node.minX >= node.maxY - node.minY;
      const ordered = segments.slice(start, end).sort((a, b) => horizontal ? a.minX + a.maxX - b.minX - b.maxX : a.minY + a.maxY - b.minY - b.maxY);
      for (let i = 0; i < ordered.length; ++i) segments[start + i] = ordered[i];
      const middle = (start + end) >>> 1; node.left = build(start, middle); node.right = build(middle, end);
    }
    return index;
  }
  build(0, segments.length);
  const stack = new Int32Array(64);
  let work = 0, winner = -1;
  const segmentDistance = (x: number, y: number, segment: Segment) => {
    const px = x - segment.x, py = y - segment.y;
    const t = segment.inverse ? clamp((px * segment.dx + py * segment.dy) * segment.inverse) : 0;
    const dx = px - t * segment.dx, dy = py - t * segment.dy;
    return dx * dx + dy * dy;
  };
  const distance = (x: number, y: number, limitSquared: number) => {
    let best = limitSquared, top = 0;
    // Scanline coherence supplies an exact upper bound; it never approximates
    // geometry, and greatly reduces repeat queries on long/densely sampled paths.
    if (winner >= 0) { if (++work > LEGACY_BODY_MAX_WORK) return NaN; best = Math.min(best, segmentDistance(x, y, segments[winner])); }
    if (best === 0) return 0;
    stack[top++] = 0;
    while (top) {
      if (++work > LEGACY_BODY_MAX_WORK) return NaN;
      const node = nodes[stack[--top]];
      if (boxDistance(x, y, node) >= best) continue;
      if (node.left >= 0) {
        const left = boxDistance(x, y, nodes[node.left]), right = boxDistance(x, y, nodes[node.right]);
        if (left < right) { if (right < best) stack[top++] = node.right; if (left < best) stack[top++] = node.left; }
        else { if (left < best) stack[top++] = node.left; if (right < best) stack[top++] = node.right; }
      } else for (let i = node.start; i < node.end; ++i) {
        if (i === winner) continue;
        if (++work > LEGACY_BODY_MAX_WORK) return NaN;
        const squared = segmentDistance(x, y, segments[i]);
        if (squared < best) { best = squared; winner = i; if (best === 0) return 0; }
      }
    }
    return best;
  };
  return { distance, work: () => work, segments: segments.length };
}

export interface LegacyBodyRaster {
  pixels: Uint8ClampedArray<ArrayBuffer>; pixelWidth: number; pixelHeight: number;
  minX: number; minY: number; width: number; height: number;
}

/** Shared SmoothPath max-u union, with a separately selected material LUT. */
export function rasterizeBodyProfile(path: readonly Vec2[], radius: number, makeLut: () => Uint8Array, diagnostics?: LegacyBodyDiagnostics, options?: LegacyBodyRasterOptions): LegacyBodyRaster | null {
  const reject = (status: LegacyBodyDiagnostics['status']) => { if (diagnostics) diagnostics.status = status; return null; };
  if (diagnostics) { diagnostics.inputSegments = path.length - 1; diagnostics.workUnits = 0; }
  if (path.length < 2 || !Number.isFinite(radius) || radius <= 0) return reject('invalid-input');
  if (path.length - 1 > LEGACY_BODY_MAX_SEGMENTS) return reject('segment-limit');
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const point of path) {
    if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) return reject('invalid-input');
    minX = Math.min(minX, point.x); minY = Math.min(minY, point.y); maxX = Math.max(maxX, point.x); maxY = Math.max(maxY, point.y);
  }
  for (let i = 1; i < path.length; ++i) {
    if (!Number.isFinite((path[i].x - path[i - 1].x) ** 2 + (path[i].y - path[i - 1].y) ** 2)) return reject('invalid-input');
  }
  const ss = options?.density ?? LEGACY_BODY_SUPERSAMPLE, clip = options?.clip;
  if (!Number.isFinite(ss) || ss <= 0 || ss > LEGACY_BODY_SUPERSAMPLE) return reject('invalid-input');
  if (clip && (![clip.minX, clip.minY, clip.maxX, clip.maxY].every(Number.isFinite) || clip.minX > clip.maxX || clip.minY > clip.maxY)) return reject('invalid-input');
  const pad = Math.max(1, 1 / ss), originX = clip?.minX ?? 0, originY = clip?.minY ?? 0;
  minX = Math.max(minX - radius - pad, clip ? clip.minX - pad : -Infinity);
  minY = Math.max(minY - radius - pad, clip ? clip.minY - pad : -Infinity);
  maxX = Math.min(maxX + radius + pad, clip ? clip.maxX + pad : Infinity);
  maxY = Math.min(maxY + radius + pad, clip ? clip.maxY + pad : Infinity);
  if (minX >= maxX || minY >= maxY) return reject('outside-viewport');
  // With viewport sampling, align to the root canvas's pixel-grid origin.
  const left = Math.floor((minX - originX) * ss), top = Math.floor((minY - originY) * ss);
  const right = Math.ceil((maxX - originX) * ss), bottom = Math.ceil((maxY - originY) * ss);
  minX = originX + left / ss; minY = originY + top / ss;
  const pixelWidth = right - left, pixelHeight = bottom - top;
  if (!Number.isSafeInteger(pixelWidth) || !Number.isSafeInteger(pixelHeight) || pixelWidth <= 0 || pixelHeight <= 0
    || pixelWidth > LEGACY_BODY_MAX_SIDE || pixelHeight > LEGACY_BODY_MAX_SIDE || pixelWidth * pixelHeight > LEGACY_BODY_MAX_PIXELS) return reject('image-limit');
  const pixels = new Uint8ClampedArray(pixelWidth * pixelHeight * 4), index = distanceIndex(path), lut = makeLut();
  if (diagnostics) { diagnostics.uniqueSegments = index.segments; diagnostics.pixels = pixelWidth * pixelHeight; }
  const textureWidth = lut.length / 4, squaredRadius = radius * radius;
  for (let tileY = 0; tileY < pixelHeight; tileY += 16) for (let tileX = 0; tileX < pixelWidth; tileX += 16) {
    const endX = Math.min(tileX + 16, pixelWidth), endY = Math.min(tileY + 16, pixelHeight);
    const centreX = minX + (tileX + endX) / (2 * ss), centreY = minY + (tileY + endY) / (2 * ss);
    // Distance to a set is 1-Lipschitz: an empty expanded centre query proves
    // every pixel in this tile lies outside the body. No sampled approximation.
    const reach = radius + Math.hypot(endX - tileX, endY - tileY) / (2 * ss), reachSquared = reach * reach;
    const centreDistance = index.distance(centreX, centreY, reachSquared);
    if (!Number.isFinite(centreDistance)) { if (diagnostics) diagnostics.workUnits = index.work(); return reject('work-limit'); }
    if (centreDistance >= reachSquared) continue;
    for (let py = tileY; py < endY; ++py) {
      const y = minY + (py + .5) / ss;
      for (let px = tileX; px < endX; ++px) {
      const squared = index.distance(minX + (px + .5) / ss, y, squaredRadius);
      if (!Number.isFinite(squared)) { if (diagnostics) diagnostics.workUnits = index.work(); return reject('work-limit'); }
      if (squared >= squaredRadius) continue;
      const u = legacyHalfDistance(f(1 - Math.sqrt(squared) / radius));
      if (u <= 0) continue;
      const x = u * textureWidth - .5, left = Math.floor(x), fraction = x - left;
      const a = clamp(left, 0, textureWidth - 1) * 4, b = clamp(left + 1, 0, textureWidth - 1) * 4;
      const offset = (py * pixelWidth + px) * 4;
      for (let channel = 0; channel < 4; ++channel) pixels[offset + channel] = Math.round(lut[a + channel] + fraction * (lut[b + channel] - lut[a + channel]));
      }
    }
  }
  if (diagnostics) { diagnostics.status = 'ready'; diagnostics.workUnits = index.work(); }
  return { pixels, pixelWidth, pixelHeight, minX, minY, width: pixelWidth / ss, height: pixelHeight / ss };
}

/** Legacy's material remains independent from the normal default/Argon style. */
export function rasterizeLegacySliderBody(path: readonly Vec2[], radius: number, track: BodyRgb, border: BodyRgba, diagnostics?: LegacyBodyDiagnostics, options?: LegacyBodyRasterOptions): LegacyBodyRaster | null {
  return rasterizeBodyProfile(path, radius, () => legacyBodyLut(radius, track, border), diagnostics, options);
}

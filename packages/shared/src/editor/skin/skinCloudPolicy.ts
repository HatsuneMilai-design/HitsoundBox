import type { SkinConfig } from './types';
import { SKIN_LIMITS } from './types';

export const SKIN_MANIFEST_MAX = 128 * 1024;
export const SKIN_SHA = /^[a-f0-9]{64}$/;
export const SKIN_ID = /^[a-zA-Z0-9_-]{1,64}$/;
export interface CloudSkinAsset { path: string; sha256: string; size: number }
export interface CloudSkinManifest {
  format: 'hitsoundbox-skin'; version: 1; name: string; author: string;
  config: SkinConfig; assets: CloudSkinAsset[];
}
export interface CloudSkinSummary {
  id: string; name: string; author: string; fileCount: number; size: number; createdAt: number;
}
const invalid = () => new Error('皮肤清单无效或超过容量限制');
const hasControl = (v: string) => [...v].some(ch => ch.charCodeAt(0) < 32 || ch.charCodeAt(0) === 127);
const text = (v: unknown, max: number, empty = false): v is string => typeof v === 'string' && (empty || v.trim().length > 0) && v.length <= max && !hasControl(v);
const rgb = (v: unknown): boolean => Array.isArray(v) && v.length === 3 && v.every(n => Number.isInteger(n) && n >= 0 && n <= 255);
export function validSkinPath(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 240 && value === value.toLowerCase()
    && !/[\\:]/.test(value) && !hasControl(value) && value.split('/').every(s => s && s !== '.' && s !== '..')
    && /\.(?:png|jpe?g|webp|wav|ogg|mp3)$/.test(value);
}
export function validateSkinConfig(raw: unknown): asserts raw is SkinConfig {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw invalid();
  const c = raw as SkinConfig;
  if (!text(c.hitCirclePrefix, 160) || !validSkinPath(c.hitCirclePrefix + '.png')
    || !Number.isInteger(c.hitCircleOverlap) || Math.abs(c.hitCircleOverlap) > 128
    || typeof c.overlayAboveNumber !== 'boolean' || typeof c.sliderBallTint !== 'boolean'
    || (c.legacyVersion !== undefined && (typeof c.legacyVersion !== 'number' || !Number.isFinite(c.legacyVersion) || c.legacyVersion < 0))
    || !Array.isArray(c.comboColours) || c.comboColours.length > 8 || !c.comboColours.every(rgb)
    || (c.sliderBorder !== undefined && !rgb(c.sliderBorder))
    || (c.sliderTrackOverride !== undefined && !rgb(c.sliderTrackOverride))
    || (c.sliderBallColour !== undefined && !rgb(c.sliderBallColour))) throw invalid();
}
export function parseSkinManifest(source: string): CloudSkinManifest {
  if (new TextEncoder().encode(source).length > SKIN_MANIFEST_MAX) throw invalid();
  // Limit nesting before JSON.parse, including unrecognized fields.
  let depth = 0, quoted = false, escaped = false;
  for (const ch of source) {
    if (quoted) { if (escaped) escaped = false; else if (ch === '\\') escaped = true; else if (ch === '"') quoted = false; }
    else if (ch === '"') quoted = true;
    else if (ch === '{' || ch === '[') { if (++depth > 12) throw invalid(); }
    else if (ch === '}' || ch === ']') depth--;
  }
  const m = JSON.parse(source) as CloudSkinManifest;
  if (!m || m.format !== 'hitsoundbox-skin' || m.version !== 1 || !text(m.name, 120) || !text(m.author, 120, true)
    || !Array.isArray(m.assets) || !m.assets.length || m.assets.length > SKIN_LIMITS.maxFiles) throw invalid();
  validateSkinConfig(m.config);
  const paths = new Set<string>(), sizes = new Map<string, number>(); let total = 0;
  for (const a of m.assets) {
    if (!a || !validSkinPath(a.path) || paths.has(a.path) || !SKIN_SHA.test(a.sha256)
      || !Number.isSafeInteger(a.size) || a.size <= 0 || a.size > SKIN_LIMITS.maxFileBytes) throw invalid();
    if (sizes.has(a.sha256) && sizes.get(a.sha256) !== a.size) throw invalid();
    paths.add(a.path); sizes.set(a.sha256, a.size); total += a.size;
  }
  if (total > SKIN_LIMITS.maxSkinBytes) throw invalid();
  return m;
}

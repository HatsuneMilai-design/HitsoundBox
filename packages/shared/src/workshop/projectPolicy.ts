/** Private workshop projects are parameter manifests plus immutable original audio, never executable paths. */
import { parseRecipe, type Patch } from './model';
import { parseSampleOrigin, type SampleOrigin } from './drumSources';
export const PROJECT_MANIFEST_MAX = 256 * 1024;
export const PROJECT_AUDIO_MAX = 20 * 1024 * 1024;
export const PROJECT_TOTAL_MAX = 128 * 1024 * 1024;
export const PROJECT_SHA = /^[0-9a-f]{64}$/;
export const PROJECT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export interface ProjectTrack { id: string; patch: Patch; note: number; included: boolean; sample: { sha256: string; name: string; origin?: SampleOrigin } | null }
export interface ProjectManifest { kind: 'osl-workshop-project'; version: 1; name: string; activeId: string; tracks: ProjectTrack[]; assets: { sha256: string; size: number }[] }
const fail = (): never => { throw Object.assign(new Error('工坊工程格式无效、素材缺失或超出安全限制'), { status: 400 }); };
const cleanString = (value: unknown, max: number, empty = false): value is string => typeof value === 'string' && (empty || value.length > 0) && value.length <= max && [...value].every(c => c.charCodeAt(0) >= 32 && c.charCodeAt(0) !== 127);
export function parseProjectManifest(value: unknown): ProjectManifest {
  if (!value || typeof value !== 'object') return fail();
  const p = value as Partial<ProjectManifest>;
  if (p.kind !== 'osl-workshop-project' || p.version !== 1 || !cleanString(p.name, 80, true) || !cleanString(p.activeId, 128) || !Array.isArray(p.tracks) || p.tracks.length < 1 || p.tracks.length > 16 || !Array.isArray(p.assets) || p.assets.length > 16) return fail();
  const assets = new Map<string, number>(); let total = 0;
  for (const a of p.assets) {
    if (!a || typeof a.sha256 !== 'string' || !PROJECT_SHA.test(a.sha256) || assets.has(a.sha256) || !Number.isSafeInteger(a.size) || a.size < 1 || a.size > PROJECT_AUDIO_MAX) return fail();
    assets.set(a.sha256, a.size); total += a.size;
  }
  if (total > PROJECT_TOTAL_MAX) return fail();
  const ids = new Set<string>(), used = new Set<string>();
  const tracks = p.tracks.map(t => {
    if (!t || !cleanString(t.id, 128) || ids.has(t.id) || !Number.isInteger(t.note) || t.note < 0 || t.note > 127 || typeof t.included !== 'boolean') return fail();
    ids.add(t.id); let sample: ProjectTrack['sample'] = null;
    if (t.sample !== null) {
      const s = t.sample;
      // Display metadata is not an archive/object path. Preserve all imported names/formats.
      if (!s || typeof s.sha256 !== 'string' || !assets.has(s.sha256) || !cleanString(s.name, 256)) return fail();
      const origin = parseSampleOrigin(s.origin);
      if (s.origin !== undefined && !origin) return fail();
      sample = { sha256: s.sha256, name: s.name, ...(origin ? { origin } : {}) }; used.add(s.sha256);
    }
    return { id: t.id, patch: parseRecipe(JSON.stringify(t.patch)), sample, note: t.note, included: t.included };
  });
  if (!ids.has(p.activeId) || used.size !== assets.size) return fail();
  return { kind: 'osl-workshop-project', version: 1, name: p.name, activeId: p.activeId, tracks, assets: [...assets].map(([sha256, size]) => ({ sha256, size })) };
}
export function parseProjectJson(text: string): ProjectManifest {
  if (new TextEncoder().encode(text).byteLength > PROJECT_MANIFEST_MAX) return fail();
  return parseProjectManifest(JSON.parse(text));
}

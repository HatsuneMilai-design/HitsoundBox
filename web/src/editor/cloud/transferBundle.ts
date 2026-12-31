import { MAX_COMPOSITE_SAMPLE_LAYERS } from '../hitsound/compositeSamples';
// 收到的云端快照只经转交端点读取，落盘时分配新 ID，绝不继承发送者的云同步标记。
import { downloadCloudSave, type CloudManifest, type RestoredFile } from './cloudBundle';
import type { TransferApi } from './transferApi';
import { parseProjectFile } from '../persistence/projectFile';
import type { EditorBeatmapData } from '../beatmap/types';
import type { EditorProjectStore, ProjectAssetStore, StoredProjectAssets } from '../persistence/localStore';
import { validateCloudManifest } from './cloudManifestPolicy';
import { publishWithCloudMidi } from '../midi/cloudMidi';

const SHA = /^[a-f0-9]{64}$/;
const MAX_BYTES = 1024 * 1024 * 1024;
const MAX_ITEMS = 100_000;
const MAX_COORD = 131_072;
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype', '__definegetter__', '__definesetter__', '__lookupgetter__', '__lookupsetter__']);
function invalid(): never { throw new Error('收到的地图文件格式不对'); }
const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const number = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && Math.abs(value) <= 2147483647;
const coord = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && Math.abs(value) <= MAX_COORD;
const safeKey = (key: string) => !FORBIDDEN_KEYS.has(key.toLowerCase());
const safeRelName = (value: unknown): value is string => {
  // 归档可包含 storyboard 等子目录，两个分隔符都必须执行同样的路径校验。
  // eslint-disable-next-line no-control-regex
  if (!text(value) || value.length > 260 || /[:\u0000-\u001f\u007f]/.test(value)) return false;
  return value.split(/[/\\]/).every((part) => part !== '' && part !== '.' && part !== '..');
};
const text = (value: unknown): value is string => typeof value === 'string';
const line = (value: unknown): value is string => text(value) && !/[\r\n]/.test(value);
const bank = (value: unknown) => ['normal', 'soft', 'drum'].includes(value as string);
const flags = (v: unknown) => object(v) && ['whistle', 'finish', 'clap'].every((key) => typeof v[key] === 'boolean');
const pair = (v: unknown) => object(v) && bank(v.normalSet) && bank(v.additionSet);
const safeEntryKey = (value: unknown): value is string => {
  if (!text(value) || value.length > 512) return false;
  const sep = value.indexOf('|');
  if (sep < 0) return false;
  const base = value.slice(0, sep), path = value.slice(sep + 1);
  const localBase = /^\/(?:community\/\d+|sounds|sounds-extra|samples(?:\/[\w.-]+)*)$/;
  const dotSegment = (segment: string) => segment === '..' || segment === '.';
  if (!path || base.split('/').some(dotSegment) || path.split('/').some(dotSegment) || base.includes('://') || (base && !localBase.test(base))) return false;
  // eslint-disable-next-line no-control-regex
  return !/[\u0000-\u001f\u007f]/.test(path);
};

function validLayer(layer: unknown): boolean {
  if (!object(layer)) return false;
  if (layer.kind === 'embedded') return safeRelName(layer.filename);
  if (layer.kind === 'library') return safeEntryKey(layer.entryKey);
  return layer.kind === 'default' && bank(layer.bank) && text(layer.name) && layer.name.length <= 260 &&
    /^[a-z0-9_-]+$/i.test(layer.name) && safeKey(layer.name);
}

function validSource(source: unknown): boolean {
  if (!object(source) || source.kind !== 'composite') return validLayer(source);
  return Array.isArray(source.layers) && source.layers.length >= 2 && source.layers.length <= MAX_COMPOSITE_SAMPLE_LAYERS &&
    Array.from(source.layers).every(validLayer);
}

/** 跨玩家的 JSON 必须先通过形状／数值／展开数量校验，再交给派生渲染器。 */
export function validateTransferredBeatmap(data: EditorBeatmapData): void {
  if (!object(data) || !object(data.general) || !object(data.editor) || !object(data.difficulty) || !object(data.metadata)) invalid();
  for (const key of ['audioLeadIn', 'previewTime', 'sampleVolume', 'stackLeniency'] as const) if (!number(data.general[key])) invalid();
  if (!line(data.general.audioFilename) || !bank(data.general.sampleSet)) invalid();
  for (const key of ['distanceSpacing', 'beatDivisor', 'gridSize', 'timelineZoom'] as const) if (!number(data.editor[key])) invalid();
  if (!Array.isArray(data.editor.bookmarks) || !data.editor.bookmarks.every(number)) invalid();
  for (const value of Object.values(data.difficulty)) if (!number(value)) invalid();
  for (const key of ['title', 'titleUnicode', 'artist', 'artistUnicode', 'creator', 'version', 'source', 'tags'] as const) if (!line(data.metadata[key])) invalid();
  if (!number(data.metadata.beatmapId) || !number(data.metadata.beatmapSetId)) invalid();
  if (!Array.isArray(data.timingPoints) || !Array.isArray(data.hitObjects) || data.timingPoints.length + data.hitObjects.length > MAX_ITEMS) invalid();
  for (const row of data.timingPoints) {
    if (!object(row) || !['time', 'beatLength', 'meter', 'sampleIndex', 'volume', 'effects'].every((key) => number(row[key])) || !bank(row.sampleSet) || typeof row.uninherited !== 'boolean') invalid();
  }
  let nodes = 0;
  const ids = new Set<string>();
  for (const hit of data.hitObjects) {
    if (!object(hit) || !text(hit.id) || ids.has(hit.id) || !['x', 'y', 'time', 'comboOffset'].every((key) => number(hit[key])) || !flags(hit.hitSound) || !pair(hit.hitSample)) invalid();
    ids.add(hit.id);
    if (!number(hit.hitSample.customIndex) || !number(hit.hitSample.volume)) invalid();
    if (hit.hitSample.rawFilename !== undefined && (!line(hit.hitSample.rawFilename) || hit.hitSample.rawFilename.length > 512)) invalid();
    if (hit.hitSample.sampleRef !== undefined) {
      const ref = hit.hitSample.sampleRef;
      if (!object(ref) || ref.kind !== 'library' || !safeEntryKey(ref.entryKey)) invalid();
    }
    for (const key of ['normalSetInherit', 'additionSetInherit'] as const) {
      if (hit.hitSample[key] !== undefined && typeof hit.hitSample[key] !== 'boolean') invalid();
    }
    if (hit.kind === 'slider') {
      if (!Number.isSafeInteger(hit.spanCount) || hit.spanCount < 1 || hit.spanCount > 10_000 || !Array.isArray(hit.curvePoints) || hit.curvePoints.length < 1 || hit.curvePoints.length > 512 || !Array.isArray(hit.edgeSounds) || !Array.isArray(hit.edgeSets)) invalid();
      nodes += hit.spanCount + hit.curvePoints.length;
      if (nodes > MAX_ITEMS || (hit.pixelLength !== null && (!number(hit.pixelLength) || hit.pixelLength < 0))) invalid();
      if (!hit.curvePoints.every((p) => object(p) && coord(p.x) && coord(p.y) && (p.type === undefined || ['L', 'B', 'P', 'C'].includes(p.type))) || !hit.edgeSounds.every(flags) || !hit.edgeSets.every(pair)) invalid();
    } else if (hit.kind === 'spinner') {
      if (!number(hit.endTime)) invalid();
    } else if (hit.kind !== 'circle') invalid();
  }
  if (!object(data.events) || !Array.isArray(data.events.breaks) || !Array.isArray(data.events.videos) || !data.events.breaks.every((b) => object(b) && number(b.start) && number(b.end)) || !(data.events.background === undefined || line(data.events.background)) || !data.events.videos.every((v) => object(v) && line(v.filename) && number(v.offset))) invalid();
  if (!object(data.colours) || !Array.isArray(data.colours.combo) || !data.colours.combo.every((c) => Array.isArray(c) && c.length === 3 && c.every(number))) invalid();
  if (!object(data.sampleFiles)) invalid();
  for (const [key, source] of Object.entries(data.sampleFiles)) {
    if (!safeKey(key) || !validSource(source)) invalid();
  }
}

/** 玩家提供的云清单共用此校验，公开讨论与定向收件遵守同一加载边界。 */
export function validateIncomingCloudManifest(value: unknown): asserts value is CloudManifest {
  validateCloudManifest(value);
  if (!object(value) || value.v !== 1 || !object(value.project)) invalid();
  let project;
  try { project = parseProjectFile(JSON.stringify({ ...value.project, updatedAt: Date.now() })); }
  catch { invalid(); }
  validateTransferredBeatmap(project.beatmap);
  if (!object(project.sampleMap) || !Object.keys(project.sampleMap).every(safeKey) || !Object.values(project.sampleMap).every(line)) invalid();
  const named = (v: unknown) => object(v) && safeRelName(v.filename) && SHA.test(v.sha as string);
  if (!(value.audio === null || named(value.audio)) || !(value.background === null || named(value.background))) invalid();
  if (value.thumbnail != null && !named(value.thumbnail)) invalid();
  for (const key of ['backgroundFiles', 'embeddedSamples', 'extraFiles']) {
    if (key === 'extraFiles' && value[key] === undefined) continue;
    if (!Array.isArray(value[key]) || !(value[key] as unknown[]).every(named)) invalid();
  }
  if (!Array.isArray(value.difficulties) || !value.difficulties.every((v) => object(v) && text(v.id) && SHA.test(v.sha as string))) invalid();
  const set = project.difficultySet;
  if (set !== null && (!object(set) || !text(set.currentId) || !Array.isArray(set.entries) || set.entries.length > 1000 || !set.entries.every((e) => object(e) && text(e.id) && text(e.version) && text(e.filename) && number(e.mode) && number(e.objectCount)))) invalid();
}

export async function downloadReceivedMap(api: TransferApi, id: string, signal?: AbortSignal): Promise<RestoredFile> {
  const { save } = await api.accept(id, signal);
  if (!SHA.test(save.manifest) || !Array.isArray(save.blobs) || save.blobs.length > 1000 || !save.blobs.includes(save.manifest) || save.size > MAX_BYTES) invalid();
  const restored = await downloadCloudSave({
    getSave: async () => save,
    getBlob: (sha, downloadSignal, maxBytes) => api.getBlob(id, sha, downloadSignal, maxBytes),
  }, id, signal, validateIncomingCloudManifest);
  for (const { track } of restored.midi?.tracks ?? []) {
    for (const { customSample } of track.channels ?? []) {
      if (customSample?.source === 'library' && !safeEntryKey(customSample.entryKey)) invalid();
    }
  }
  for (const d of restored.difficulties) {
    signal?.throwIfAborted();
    if (d.stored.kind === 'beatmap') validateTransferredBeatmap(d.stored.beatmap);
    else if (d.stored.kind !== 'raw' || !text(d.stored.text)) invalid();
  }
  signal?.throwIfAborted();
  // 不使用传入的项目 ID／时间戳：防止覆盖本机原图，或伪造 cloudSyncedAt 导致刷新时清除。
  restored.record = { ...restored.record, id: `received_${id}`, name: save.name, createdAt: Date.now(), updatedAt: Date.now() };
  delete restored.record.cloudSyncedAt;
  return restored;
}

/** 资产全量写好后再发布本机记录；失败时清掉临时内容，避免刷新恢复半份地图。 */
export async function writeReceivedMap(store: EditorProjectStore, assets: ProjectAssetStore, r: RestoredFile, signal?: AbortSignal): Promise<void> {
  const id = r.record.id;
  const write = async (operation: () => Promise<unknown>) => {
    signal?.throwIfAborted();
    await operation();
    signal?.throwIfAborted();
  };
  try {
    signal?.throwIfAborted();
    if (r.audio) { const f = r.audio; await write(() => assets.saveAudio(id, f.filename, f.blob)); }
    if (r.background) { const f = r.background; await write(() => assets.saveBackground(id, f.filename, f.blob)); }
    for (const f of r.backgroundFiles) await write(() => assets.saveBackgroundFile(id, f.filename, f.blob));
    for (const f of r.embeddedSamples) await write(() => assets.saveEmbeddedSample(id, f.filename, f.blob));
    for (const d of r.difficulties) await write(() => assets.saveDifficulty(id, d.id, d.stored));
    for (const f of r.extraFiles) await write(() => assets.saveExtraFile(id, f.filename, f.blob));
    signal?.throwIfAborted();
    await publishWithCloudMidi(id, r.midi, async (committedMidi) => {
      const snapAssets: StoredProjectAssets = {
        audio: r.audio ?? null,
        background: r.background ?? null,
        backgroundFiles: r.backgroundFiles,
        embeddedSamples: r.embeddedSamples,
        difficulties: r.difficulties,
        extraFiles: r.extraFiles,
        ...committedMidi,
      };
      await write(() => store.saveSnapshotWithAssets(r.record, snapAssets));
      await write(() => store.save(r.record));
    }, signal);
  } catch (error) {
    await store.delete(id).catch(() => {});
    await assets.deleteAllFor(id).catch(() => {});
    throw error;
  }
}

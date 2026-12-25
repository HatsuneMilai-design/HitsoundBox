import { strFromU8, strToU8, Unzip, UnzipInflate, unzipSync, zipSync, type Zippable } from 'fflate';
import { CUSTOM_MIDI_MAX_BYTES } from '../midi/customTimbre';
import { CUSTOM_SAMPLE_ID_RE, parseMidiTrack, type MidiTrack } from '../midi/midiTrack';

export const HSB_PROJECT_EXTENSION = '.hsb';
export const HSB_MAGIC = new Uint8Array([0x48, 0x53, 0x42, 0x50, 0x41, 0x43, 0x4b, 0x01]); // "HSBPACK\x01"
export const HSB_FORMAT_VERSION = 1;
export const HSB_HEADER_BYTES = 56;
export const HSB_MAX_BYTES = 128 * 1024 * 1024;
const HSB_MAX_ENTRIES = 5000;
const HSB_MAX_UNZIPPED_BYTES = 256 * 1024 * 1024;
const HSB_DOMAIN_TAG = strToU8('HitsoundBox-Exclusive-Project-Archive-v1');

export interface HsbArchiveBlob {
  filename: string;
  mime: string;
  bytes: Uint8Array;
}

export interface HsbArchiveDifficulty {
  id: string;
  stored: unknown;
}

export interface HsbCustomMidiSample {
  id: string;
  filename: string;
  mime: string;
  bytes: Uint8Array;
}

export interface HsbArchiveBundle<TProject = unknown> {
  formatVersion: 1;
  exportedAt: number;
  project: TProject;
  midiTracks: Record<string, MidiTrack>;
  customMidiSamples?: HsbCustomMidiSample[];
  audio: HsbArchiveBlob | null;
  background: HsbArchiveBlob | null;
  backgroundFiles: HsbArchiveBlob[];
  embeddedSamples: HsbArchiveBlob[];
  extraFiles: HsbArchiveBlob[];
  difficulties: HsbArchiveDifficulty[];
}

interface HsbManifestBlobEntry {
  entry: string;
  filename: string;
  mime: string;
}

interface HsbManifestCustomMidiSampleEntry extends HsbManifestBlobEntry {
  id: string;
}

interface HsbManifest<TProject = unknown> {
  formatVersion: 1;
  exportedAt: number;
  project: TProject;
  midiTracks: Record<string, unknown>;
  customMidiSamples?: HsbManifestCustomMidiSampleEntry[];
  audio: HsbManifestBlobEntry | null;
  background: HsbManifestBlobEntry | null;
  backgroundFiles: HsbManifestBlobEntry[];
  embeddedSamples: HsbManifestBlobEntry[];
  extraFiles: HsbManifestBlobEntry[];
  difficulties: { id: string; entry: string }[];
}

export function isHsbFilename(name: string): boolean {
  return /\.hsb$/i.test(name.trim());
}

function assertSafeRelativeName(raw: string, label: string): string {
  const normalized = raw.replace(/\\/g, '/').trim();
  if (!normalized || normalized.length > 260 || normalized.includes('\0')) {
    throw new Error(`工程包包含非法${label}名称`);
  }
  if (normalized.startsWith('/') || /^[a-zA-Z]:/.test(normalized)) {
    throw new Error(`工程包包含越界${label}路径`);
  }
  const segs = normalized.split('/');
  if (segs.some((s) => !s || s === '.' || s === '..')) {
    throw new Error(`工程包包含非法路径段（${label}）`);
  }
  return normalized;
}

function assertSafeZipEntryKey(entry: string): string {
  const safe = assertSafeRelativeName(entry, '条目');
  if (!safe.startsWith('assets/') && !safe.startsWith('difficulties/') && safe !== 'manifest.json') {
    throw new Error('工程包内部条目路径不合法');
  }
  return safe;
}

function generateSalt(): Uint8Array {
  const salt = new Uint8Array(8);
  if (typeof globalThis.crypto !== 'undefined' && typeof globalThis.crypto.getRandomValues === 'function') {
    globalThis.crypto.getRandomValues(salt);
    return salt;
  }
  for (let i = 0; i < salt.length; i++) {
    salt[i] = Math.floor(Math.random() * 256);
  }
  return salt;
}

async function sha256Bytes(data: Uint8Array): Promise<Uint8Array> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) {
    throw new Error('当前环境缺少 SHA-256 校验支持');
  }
  const copy = new Uint8Array(data.byteLength);
  copy.set(data);
  const digest = await subtle.digest('SHA-256', copy.buffer);
  return new Uint8Array(digest);
}

/** Derive a 256-bit mask seed from app domain key + 8-byte archive salt and XOR-mask bytes via sfc32. */
async function transformPayloadWithMask(payload: Uint8Array, salt: Uint8Array): Promise<Uint8Array> {
  const seedInput = new Uint8Array(HSB_DOMAIN_TAG.length + salt.length);
  seedInput.set(HSB_DOMAIN_TAG, 0);
  seedInput.set(salt, HSB_DOMAIN_TAG.length);
  const seed = await sha256Bytes(seedInput);
  const view = new DataView(seed.buffer, seed.byteOffset, seed.byteLength);

  let a = view.getUint32(0, true) ^ view.getUint32(16, true);
  let b = view.getUint32(4, true) ^ view.getUint32(20, true);
  let c = view.getUint32(8, true) ^ view.getUint32(24, true);
  let d = (view.getUint32(12, true) ^ view.getUint32(28, true)) | 1;

  // Warm up sfc32 state
  for (let i = 0; i < 12; i++) {
    const t = (((a + b) | 0) + d) | 0;
    d = (d + 1) | 0;
    a = b ^ (b >>> 9);
    b = (c + (c << 3)) | 0;
    c = ((c << 21) | (c >>> 11)) + t | 0;
  }

  const out = new Uint8Array(payload.length);
  let i = 0;
  while (i + 4 <= payload.length) {
    const t = (((a + b) | 0) + d) | 0;
    d = (d + 1) | 0;
    a = b ^ (b >>> 9);
    b = (c + (c << 3)) | 0;
    c = (((c << 21) | (c >>> 11)) + t) | 0;
    const w = t >>> 0;
    out[i] = payload[i] ^ (w & 0xff);
    out[i + 1] = payload[i + 1] ^ ((w >>> 8) & 0xff);
    out[i + 2] = payload[i + 2] ^ ((w >>> 16) & 0xff);
    out[i + 3] = payload[i + 3] ^ ((w >>> 24) & 0xff);
    i += 4;
  }
  if (i < payload.length) {
    const t = (((a + b) | 0) + d) | 0;
    const w = t >>> 0;
    for (let k = 0; i + k < payload.length; k++) {
      out[i + k] = payload[i + k] ^ ((w >>> (k * 8)) & 0xff);
    }
  }
  return out;
}

function constantTimeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a[i] ^ b[i];
  }
  return diff === 0;
}

/** Pack a full cross-device HitsoundBox project + all difficulty MIDI synths into an exclusive `.hsb` binary. */
export async function packHsbProject<TProject = unknown>(
  bundle: Omit<HsbArchiveBundle<TProject>, 'formatVersion' | 'exportedAt'> & { exportedAt?: number },
): Promise<Uint8Array> {
  const zipEntries: Zippable = {};

  const putBlob = (entry: string, blob: HsbArchiveBlob, label: string): HsbManifestBlobEntry => {
    const safeFilename = assertSafeRelativeName(blob.filename, label);
    const bytes = blob.bytes instanceof Uint8Array ? blob.bytes : new Uint8Array(blob.bytes);
    zipEntries[entry] = [bytes, { level: 0 }];
    return {
      entry,
      filename: safeFilename,
      mime: typeof blob.mime === 'string' && blob.mime ? blob.mime : 'application/octet-stream',
    };
  };

  const sanitizedMidi: Record<string, MidiTrack> = {};
  for (const [diffId, track] of Object.entries(bundle.midiTracks ?? {})) {
    if (diffId === '__proto__' || diffId === 'constructor' || diffId === 'prototype') continue;
    assertSafeRelativeName(diffId, '难度 ID');
    sanitizedMidi[diffId] = parseMidiTrack(track);
  }

  const audioMeta = bundle.audio ? putBlob('assets/audio.bin', bundle.audio, '音频') : null;
  const bgMeta = bundle.background ? putBlob('assets/background.bin', bundle.background, '主背景') : null;

  const bgFilesMeta = (bundle.backgroundFiles ?? []).map((b, i) =>
    putBlob(`assets/backgrounds/${i}.bin`, b, '难度背景'),
  );
  const embeddedMeta = (bundle.embeddedSamples ?? []).map((b, i) =>
    putBlob(`assets/embedded/${i}.bin`, b, '内嵌样本'),
  );
  const extraMeta = (bundle.extraFiles ?? []).map((b, i) =>
    putBlob(`assets/extra/${i}.bin`, b, '附带资源'),
  );

  const customMidiMeta: HsbManifestCustomMidiSampleEntry[] = [];
  const seenCustomIds = new Set<string>();
  for (const s of bundle.customMidiSamples ?? []) {
    if (!s || typeof s.id !== 'string' || !CUSTOM_SAMPLE_ID_RE.test(s.id)) {
      throw new Error('工程包包含非法自定义 MIDI 音色 ID');
    }
    if (seenCustomIds.has(s.id)) continue;
    seenCustomIds.add(s.id);
    const meta = putBlob(`assets/midi-custom/${s.id}.bin`, s, '自定义音色');
    customMidiMeta.push({ id: s.id, ...meta });
  }

  const diffsMeta = (bundle.difficulties ?? []).map((d, i) => {
    const safeId = assertSafeRelativeName(d.id, '难度 ID');
    const entry = `difficulties/${i}.json`;
    zipEntries[entry] = [strToU8(JSON.stringify(d.stored)), { level: 6 }];
    return { id: safeId, entry };
  });

  const manifest: HsbManifest<TProject> = {
    formatVersion: HSB_FORMAT_VERSION,
    exportedAt: bundle.exportedAt ?? Date.now(),
    project: portableProject(bundle.project),
    midiTracks: sanitizedMidi,
    ...(customMidiMeta.length > 0 ? { customMidiSamples: customMidiMeta } : {}),
    audio: audioMeta,
    background: bgMeta,
    backgroundFiles: bgFilesMeta,
    embeddedSamples: embeddedMeta,
    extraFiles: extraMeta,
    difficulties: diffsMeta,
  };

  zipEntries['manifest.json'] = [strToU8(JSON.stringify(manifest)), { level: 6 }];

  const zipBytes = zipSync(zipEntries);
  if (zipBytes.byteLength + HSB_HEADER_BYTES > HSB_MAX_BYTES) {
    throw new Error('工程包体积超出 128 MiB 上限，无法导出');
  }

  const salt = generateSalt();
  const digest = await sha256Bytes(zipBytes);
  const masked = await transformPayloadWithMask(zipBytes, salt);

  const out = new Uint8Array(HSB_HEADER_BYTES + masked.length);
  const headerView = new DataView(out.buffer);
  out.set(HSB_MAGIC, 0);
  headerView.setUint32(8, HSB_FORMAT_VERSION, true);
  headerView.setUint32(12, 1, true); // masked payload flag
  out.set(salt, 16);
  out.set(digest, 24);
  out.set(masked, HSB_HEADER_BYTES);
  return out;
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

// Archive v1 carries only EditorProjectFile fields. Never mutate a bound local project.
function portableProject<T>(project: T): T {
  if (!record(project)) throw new Error('.hsb 工程清单损坏');
  const result: Record<string, unknown> = {};
  for (const key of [
    'version', 'name', 'beatmap', 'formatVersion', 'sampleMap', 'audioRef',
    'embeddedSamples', 'extraFiles', 'difficultySet', 'createdAt', 'updatedAt',
  ]) {
    if (Object.hasOwn(project, key)) result[key] = project[key];
  }
  const set = result.difficultySet;
  if (record(set) && Array.isArray(set.entries)) {
    result.difficultySet = {
      ...set,
      entries: set.entries.map(entry => {
        if (!record(entry)) return entry;
        const copy = { ...entry };
        delete copy.sourceOsuFilename;
        return copy;
      }),
    };
  }
  return result as T;
}

function validStoredDifficulty(value: unknown): boolean {
  if (!record(value)) return false;
  if (value.kind === 'raw') return typeof value.text === 'string';
  const bm = value.beatmap;
  return value.kind === 'beatmap' && Number.isInteger(value.formatVersion)
    && record(value.sampleMap) && Object.values(value.sampleMap).every(v => typeof v === 'string')
    && record(bm) && record(bm.general) && record(bm.metadata) && record(bm.difficulty)
    && record(bm.events) && Array.isArray(bm.events.videos) && Array.isArray(bm.events.breaks)
    && Array.isArray(bm.timingPoints) && bm.timingPoints.every(record)
    && Array.isArray(bm.hitObjects) && bm.hitObjects.every(record);
}

function extractEntries(zip: Uint8Array): Map<string, Uint8Array> {
  const sizes = new Map<string, number>();
  let declared = 0;
  // Read the central directory without asking fflate to allocate from untrusted sizes.
  unzipSync(zip, { filter(info) {
    if (sizes.size >= HSB_MAX_ENTRIES || sizes.has(info.name)) throw new Error('.hsb 工程条目过多或重复');
    declared += info.originalSize;
    if (declared > HSB_MAX_UNZIPPED_BYTES) throw new Error('.hsb 工程解压体积超出安全限制');
    sizes.set(info.name, info.originalSize);
    return false;
  } });
  let actual = 0;
  const entries = new Map<string, Uint8Array>();
  const stream = new Unzip(file => {
    const size = sizes.get(file.name);
    if (size === undefined || entries.has(file.name)) throw new Error('.hsb 工程条目不一致');
    const output = new Uint8Array(size);
    let offset = 0;
    file.ondata = (error, chunk, final) => {
      if (error) throw error;
      actual += chunk.byteLength;
      if (actual > HSB_MAX_UNZIPPED_BYTES) throw new Error('.hsb 工程解压体积超出安全限制');
      if (offset + chunk.byteLength > size) throw new Error('.hsb 条目实际大小不符');
      output.set(chunk, offset);
      offset += chunk.byteLength;
      if (final) {
        if (offset !== size) throw new Error('.hsb 条目实际大小不符');
        entries.set(file.name, output);
      }
    };
    file.start();
  });
  stream.register(UnzipInflate);
  for (let i = 0; i < zip.length; i += 8192) {
    const end = Math.min(i + 8192, zip.length);
    stream.push(zip.subarray(i, end), end === zip.length);
  }
  if (entries.size !== sizes.size) throw new Error('.hsb 工程缺少条目');
  return entries;
}

/** Verify, unmask, and unpack an exclusive `.hsb` project binary back into all project assets and MIDI tracks. */
export async function unpackHsbProject<TProject = unknown>(
  rawBytes: Uint8Array,
): Promise<HsbArchiveBundle<TProject>> {
  const bytes = rawBytes instanceof Uint8Array ? rawBytes : new Uint8Array(rawBytes);
  if (bytes.byteLength < HSB_HEADER_BYTES) {
    throw new Error('不是有效的 HitsoundBox 工程文件（.hsb）');
  }
  if (bytes.byteLength > HSB_MAX_BYTES) {
    throw new Error('.hsb 工程文件超过 128 MiB 导入上限');
  }
  for (let i = 0; i < HSB_MAGIC.length; i++) {
    if (bytes[i] !== HSB_MAGIC[i]) {
      throw new Error('文件格式不受支持：请确认这是由 HitsoundBox 导出的 .hsb 工程文件');
    }
  }

  const headerView = new DataView(bytes.buffer, bytes.byteOffset, HSB_HEADER_BYTES);
  const version = headerView.getUint32(8, true);
  if (version !== HSB_FORMAT_VERSION) {
    throw new Error(`工程包格式版本不支持（v${version}），请升级客户端或网页端后再试`);
  }

  const flags = headerView.getUint32(12, true);
  const salt = bytes.subarray(16, 24);
  const expectedDigest = bytes.subarray(24, 56);
  const maskedPayload = bytes.subarray(HSB_HEADER_BYTES);

  const zipBytes = (flags & 1) !== 0
    ? await transformPayloadWithMask(maskedPayload, salt)
    : maskedPayload;
  const actualDigest = await sha256Bytes(zipBytes);
  if (!constantTimeEqual(expectedDigest, actualDigest)) {
    throw new Error('.hsb 工程文件校验失败，文件可能已损坏或被修改');
  }

  const files = extractEntries(zipBytes);
  const manifestBytes = files.get('manifest.json');
  if (!manifestBytes) {
    throw new Error('.hsb 工程包缺少清单文件');
  }

  let manifest: HsbManifest<TProject>;
  try {
    manifest = JSON.parse(strFromU8(manifestBytes)) as HsbManifest<TProject>;
  } catch {
    throw new Error('.hsb 工程包清单解析失败');
  }

  if (!manifest || manifest.formatVersion !== HSB_FORMAT_VERSION || !manifest.project) {
    throw new Error('.hsb 工程包清单结构无效');
  }

  let persistedBytes = 0;
  const readBlob = (meta: HsbManifestBlobEntry | null | undefined, label: string): HsbArchiveBlob | null => {
    if (!meta) return null;
    const safeEntry = assertSafeZipEntryKey(String(meta.entry ?? ''));
    const safeFilename = assertSafeRelativeName(String(meta.filename ?? ''), label);
    const data = files.get(safeEntry);
    if (!data) {
      throw new Error(`.hsb 工程包缺少资源：${safeFilename}`);
    }
    // Count each manifest reference, including aliases of one physical ZIP entry.
    persistedBytes += data.byteLength;
    if (persistedBytes > HSB_MAX_UNZIPPED_BYTES) throw new Error('.hsb 自定义音色及资源持久化总量超限');
    return {
      filename: safeFilename,
      mime: typeof meta.mime === 'string' && meta.mime ? meta.mime : 'application/octet-stream',
      bytes: data,
    };
  };

  const readBlobList = (list: unknown, label: string): HsbArchiveBlob[] => {
    if (!Array.isArray(list)) return [];
    const out: HsbArchiveBlob[] = [];
    for (const item of list) {
      const b = readBlob(item as HsbManifestBlobEntry, label);
      if (b) out.push(b);
    }
    return out;
  };

  const midiTracks: Record<string, MidiTrack> = Object.create(null) as Record<string, MidiTrack>;
  if (manifest.midiTracks && typeof manifest.midiTracks === 'object' && !Array.isArray(manifest.midiTracks)) {
    for (const [diffId, rawTrack] of Object.entries(manifest.midiTracks)) {
      if (diffId === '__proto__' || diffId === 'constructor' || diffId === 'prototype') continue;
      const safeId = assertSafeRelativeName(diffId, '难度 ID');
      midiTracks[safeId] = parseMidiTrack(rawTrack);
    }
  }

  const difficulties: HsbArchiveDifficulty[] = [];
  const siblingIds = new Set<string>();
  if (Array.isArray(manifest.difficulties)) {
    for (const diffMeta of manifest.difficulties) {
      if (!diffMeta || typeof diffMeta.id !== 'string' || typeof diffMeta.entry !== 'string') {
        throw new Error('.hsb 难度清单损坏');
      }
      const safeId = assertSafeRelativeName(diffMeta.id, '难度 ID');
      const safeEntry = assertSafeZipEntryKey(diffMeta.entry);
      const data = files.get(safeEntry);
      if (!data) throw new Error(`.hsb 工程包缺少难度：${safeId}`);
      if (siblingIds.has(safeId)) throw new Error(`.hsb 难度重复：${safeId}`);
      siblingIds.add(safeId);
      try {
        const stored: unknown = JSON.parse(strFromU8(data));
        if (!validStoredDifficulty(stored)) throw new Error();
        difficulties.push({ id: safeId, stored });
      } catch {
        throw new Error(`.hsb 工程包难度数据损坏：${safeId}`);
      }
    }
  }

  const project: unknown = manifest.project;
  const set = record(project) ? project.difficultySet : undefined;
  if (set != null) {
    if (!record(set) || !Array.isArray(set.entries) || typeof set.currentId !== 'string') {
      throw new Error('.hsb 工程包难度集损坏');
    }
    for (const entry of set.entries) {
      if (!record(entry) || typeof entry.id !== 'string') throw new Error('.hsb 难度清单损坏');
      if (entry.id !== set.currentId && !siblingIds.has(entry.id)) {
        throw new Error(`.hsb 工程包缺少难度：${entry.id}`);
      }
    }
  }

  const customMidiSamples: HsbCustomMidiSample[] = [];
  if (Array.isArray(manifest.customMidiSamples)) {
    const seenCustomIds = new Set<string>();
    for (const item of manifest.customMidiSamples) {
      if (!item || typeof item.id !== 'string' || !CUSTOM_SAMPLE_ID_RE.test(item.id)) {
        throw new Error('.hsb 工程包自定义音色 ID 非法');
      }
      if (seenCustomIds.has(item.id)) {
        throw new Error(`.hsb 工程包自定义音色 ID 重复：${item.id}`);
      }
      seenCustomIds.add(item.id);
      const blob = readBlob(item, '自定义音色');
      if (!blob || !assertSafeZipEntryKey(String(item.entry ?? '')).startsWith('assets/midi-custom/')) {
        throw new Error('.hsb 工程包自定义音色路径不合法');
      }
      if (!blob.bytes.byteLength || blob.bytes.byteLength > CUSTOM_MIDI_MAX_BYTES) {
        throw new Error('.hsb 自定义音色为空或超过 20 MiB');
      }
      customMidiSamples.push({ id: item.id, ...blob });
    }
  }

  const included = new Set(customMidiSamples.map(sample => sample.id));
  for (const track of Object.values(midiTracks)) {
    for (const { customSample } of track.channels ?? []) {
      if (customSample?.source === 'local' && !included.has(customSample.id)) {
        throw new Error(`.hsb 缺少本地自定义音色：${customSample.id}`);
      }
    }
  }

  return {
    formatVersion: HSB_FORMAT_VERSION,
    exportedAt: typeof manifest.exportedAt === 'number' && Number.isFinite(manifest.exportedAt)
      ? manifest.exportedAt
      : Date.now(),
    project: portableProject(manifest.project),
    midiTracks,
    customMidiSamples,
    audio: readBlob(manifest.audio, '音频'),
    background: readBlob(manifest.background, '主背景'),
    backgroundFiles: readBlobList(manifest.backgroundFiles, '难度背景'),
    embeddedSamples: readBlobList(manifest.embeddedSamples, '内嵌样本'),
    extraFiles: readBlobList(manifest.extraFiles, '附带资源'),
    difficulties,
  };
}

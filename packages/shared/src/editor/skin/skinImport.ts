import { Inflate, strFromU8 } from 'fflate';
import { DEFAULT_SKIN_CONFIG, LATEST_LEGACY_SKIN_VERSION, SKIN_LIMITS, type ImportedSkin, type SkinConfig, type SkinRgb } from './types';

const IMAGE = /\.(png|jpe?g|webp)$/;
const SOUND = /^(?:(?:normal|soft|drum)-(?:hitnormal|hitwhistle|hitfinish|hitclap|slidertick|sliderslide|sliderwhistle)|spinnerspin|spinnerbonus)\.(wav|ogg|mp3)$/;
const ELEMENT = /^(hitcircle|hitcircleoverlay|approachcircle|sliderstartcircle|sliderstartcircleoverlay|sliderendcircle|sliderendcircleoverlay|reversearrow|sliderfollowcircle|sliderb|sliderb-nd|sliderb-spec|sliderb[0-9]+|sliderb-0|sliderscorepoint)(?:@2x)?\.(png|jpe?g|webp)$/;

interface ZipEntry { name: string; size: number; packedSize: number; payload: number; method: number; crc: number }
const cleanLabel = (value: string) => [...value].filter(char => char.charCodeAt(0) >= 32 && char.charCodeAt(0) !== 127).join('').slice(0, 120);

function safePath(name: string): string {
  const path = name.replaceAll('\\', '/');
  if (!path || path.startsWith('/') || path.includes(':') || [...path].some(char => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127) || path.split('/').includes('..')) {
    throw new Error('皮肤压缩包含不安全的文件路径');
  }
  return path.split('/').filter(part => part && part !== '.').join('/').toLowerCase();
}

/** Only read ZIP metadata here; unsupported resources are never inflated. */
function readDirectory(data: Uint8Array): ZipEntry[] {
  const badZip = () => new Error('皮肤 ZIP 目录损坏或格式不受支持');
  if (data.length < 22) throw badZip();
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  let end = data.length - 22;
  const minimum = Math.max(0, data.length - 65557);
  while (end >= minimum && (view.getUint32(end, true) !== 0x06054b50 || end + 22 + view.getUint16(end + 20, true) !== data.length)) end--;
  if (end < minimum) throw badZip();
  const count = view.getUint16(end + 10, true);
  if (count > SKIN_LIMITS.maxEntries) throw new Error('皮肤压缩包文件数量超过 5000 个');
  if (view.getUint16(end + 4, true) || view.getUint16(end + 6, true) || view.getUint16(end + 8, true) !== count || count === 65535) throw badZip();
  const directory = view.getUint32(end + 16, true);
  if (directory + view.getUint32(end + 12, true) !== end) throw badZip();
  let cursor = directory;
  const names = new Set<string>();
  const entries: ZipEntry[] = [];
  for (let i = 0; i < count; i++) {
    if (cursor + 46 > end || view.getUint32(cursor, true) !== 0x02014b50) throw badZip();
    const flags = view.getUint16(cursor + 8, true);
    const method = view.getUint16(cursor + 10, true);
    const packedSize = view.getUint32(cursor + 20, true);
    const size = view.getUint32(cursor + 24, true);
    const crc = view.getUint32(cursor + 16, true);
    const nameLength = view.getUint16(cursor + 28, true);
    const next = cursor + 46 + nameLength + view.getUint16(cursor + 30, true) + view.getUint16(cursor + 32, true);
    const local = view.getUint32(cursor + 42, true);
    if (next > end || flags & 1 || (method !== 0 && method !== 8) || local + 30 > directory) throw badZip();
    const rawName = strFromU8(data.subarray(cursor + 46, cursor + 46 + nameLength), !(flags & 2048));
    const name = safePath(rawName);
    if (!name || names.has(name)) throw new Error('皮肤压缩包含大小写冲突或重复文件路径');
    names.add(name);
    if (view.getUint32(local, true) !== 0x04034b50 || view.getUint16(local + 8, true) !== method || view.getUint16(local + 6, true) !== flags) throw badZip();
    const localNameLength = view.getUint16(local + 26, true);
    const payload = local + 30 + localNameLength + view.getUint16(local + 28, true);
    if (payload + packedSize > directory || strFromU8(data.subarray(local + 30, local + 30 + localNameLength), !(flags & 2048)) !== rawName) throw badZip();
    cursor = next;
    if (!rawName.endsWith('/') && !rawName.endsWith('\\') && !name.startsWith('__macosx/') && !name.endsWith('/.ds_store') && name !== '.ds_store') {
      entries.push({ name, size, packedSize, payload, method, crc });
    }
  }
  if (cursor !== end) throw badZip();
  return entries;
}

const crcTable = Array.from({ length: 256 }, (_, value) => {
  let result = value;
  for (let bit = 0; bit < 8; bit++) result = result & 1 ? 0xedb88320 ^ (result >>> 1) : result >>> 1;
  return result >>> 0;
});

function decodeEntry(data: Uint8Array, entry: ZipEntry, limit: number): Uint8Array<ArrayBuffer> {
  if (entry.size > limit) throw new Error(`皮肤文件「${entry.name}」超过容量限制`);
  const chunks: Uint8Array[] = [];
  let size = 0;
  let crc = 0xffffffff;
  const collect = (chunk: Uint8Array) => {
    size += chunk.length;
    if (size > limit || size > entry.size) throw new Error(`皮肤文件「${entry.name}」真实解压大小超过限制`);
    for (const value of chunk) crc = crcTable[(crc ^ value) & 255] ^ (crc >>> 8);
    chunks.push(chunk);
  };
  if (entry.method === 0) {
    for (let pos = 0; pos < entry.packedSize; pos += 4096) collect(data.slice(entry.payload + pos, entry.payload + Math.min(pos + 4096, entry.packedSize)));
  } else {
    const inflate = new Inflate(collect);
    for (let pos = 0; pos < entry.packedSize; pos += 4096) inflate.push(data.subarray(entry.payload + pos, entry.payload + Math.min(pos + 4096, entry.packedSize)), pos + 4096 >= entry.packedSize);
    if (!entry.packedSize) inflate.push(new Uint8Array(), true);
  }
  if (size !== entry.size || ((crc ^ 0xffffffff) >>> 0) !== entry.crc) throw new Error(`皮肤文件「${entry.name}」已损坏`);
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
  return bytes;
}

function rgb(value: string | undefined): SkinRgb | undefined {
  if (!value || !/^\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}\s*$/.test(value)) return;
  const values = value.split(',').map(Number);
  return values.every(v => v <= 255) ? values as SkinRgb : undefined;
}

export function parseSkinIni(text: string | null): { name: string; author: string; config: SkinConfig; warnings: string[] } {
  const sections: Record<string, Record<string, string>> = Object.create(null);
  let current = '';
  const warnings: string[] = [];
  for (const raw of (text ?? '').replace(/^\uFEFF/, '').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('//') || line.startsWith(';')) continue;
    const section = /^\[([^\]]+)\]/.exec(line);
    if (section) { current = section[1].trim().toLowerCase(); sections[current] ??= Object.create(null); continue; }
    const colon = line.indexOf(':');
    if (current && colon >= 0) sections[current][line.slice(0, colon).trim().toLowerCase()] = line.slice(colon + 1).split('//')[0].trim();
  }
  const general = sections.general ?? {};
  const fonts = sections.fonts ?? {};
  const colours = sections.colours ?? {};
  const config: SkinConfig = { ...DEFAULT_SKIN_CONFIG, comboColours: [] };
  // LegacySkinDecoder starts a present configuration stream at 1.0. With no
  // stream, LegacySkin's nullable version lookup falls back to latest (2.7).
  config.legacyVersion = text === null ? LATEST_LEGACY_SKIN_VERSION : 1;
  if (general.version === 'latest') config.legacyVersion = LATEST_LEGACY_SKIN_VERSION;
  else if (general.version !== undefined) {
    const version = Number(general.version);
    if (/^(?:\d+(?:\.\d*)?|\.\d+)$/.test(general.version) && Number.isFinite(version)) config.legacyVersion = version;
    else warnings.push('皮肤版本无效，已使用 1.0 兼容模式');
  }
  if (fonts.hitcircleprefix) {
    try {
      const prefix = safePath(fonts.hitcircleprefix);
      if (!prefix || prefix.length > 160 || /\.(png|jpe?g|webp)$/i.test(prefix)) throw new Error();
      config.hitCirclePrefix = prefix;
    } catch { warnings.push('数字图片前缀无效，已使用 default'); }
  }
  if (fonts.hitcircleoverlap !== undefined) {
    const overlap = Number(fonts.hitcircleoverlap);
    if (Number.isInteger(overlap) && overlap >= -128 && overlap <= 128) config.hitCircleOverlap = overlap;
    else warnings.push('数字重叠值无效或超出 −128～128，已使用默认值');
  }
  config.overlayAboveNumber = (general.hitcircleoverlayabovenumber ?? general.hitcircleoverlayabovenumer) !== '0';
  config.sliderBallTint = (general.allowsliderballtint ?? general.sliderballtint) === '1';
  for (let index = 1; index <= 8; index++) {
    const colour = rgb(colours[`combo${index}`]);
    if (colour) config.comboColours.push(colour);
    else if (colours[`combo${index}`] !== undefined) warnings.push(`Combo${index} 颜色无效，已忽略`);
  }
  config.sliderBorder = rgb(colours.sliderborder);
  config.sliderTrackOverride = rgb(colours.slidertrackoverride);
  config.sliderBallColour = rgb(colours.sliderball);
  if (sections.mania || sections.catchthebeat || sections.taiko) warnings.push('仅应用 osu!standard 元素，其他游戏模式配置已忽略');
  return { name: cleanLabel(general.name ?? ''), author: cleanLabel(general.author ?? ''), config, warnings };
}

export function isSupportedSkinFile(name: string, config: SkinConfig): boolean {
  const isDigit = IMAGE.test(name) && new RegExp(`^${config.hitCirclePrefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}-[0-9](?:@2x)?\\.(?:png|jpe?g|webp)$`).test(name);
  return ELEMENT.test(name) || SOUND.test(name) || isDigit;
}

/** Inspect dimensions before any browser image decoder allocates its output. */
export function skinImageSize(bytes: Uint8Array, filename: string): { width: number; height: number } {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const badImage = () => new Error(`皮肤图片「${filename}」格式损坏或不受支持`);
  if (filename.endsWith('.png')) {
    if (bytes.length < 33 || view.getUint32(0) !== 0x89504e47 || view.getUint32(4) !== 0x0d0a1a0a || view.getUint32(8) !== 13 || view.getUint32(12) !== 0x49484452) throw badImage();
    let cursor = 8;
    while (cursor + 12 <= bytes.length) {
      const length = view.getUint32(cursor);
      if (length > bytes.length - cursor - 12) throw badImage();
      if (view.getUint32(cursor + 4) === 0x6163544c) throw new Error(`皮肤图片「${filename}」是动画 PNG，仅支持静态图片`);
      cursor += 12 + length;
    }
    return { width: view.getUint32(16), height: view.getUint32(20) };
  }
  if (/\.jpe?g$/.test(filename)) {
    if (bytes.length < 4 || view.getUint16(0) !== 0xffd8) throw badImage();
    let cursor = 2;
    while (cursor + 3 < bytes.length) {
      if (bytes[cursor++] !== 255) throw badImage();
      while (bytes[cursor] === 255) cursor++;
      const marker = bytes[cursor++];
      if (marker === 0xd9 || marker === 0xda) break;
      if (marker === 0x01 || marker >= 0xd0 && marker <= 0xd8) continue;
      if (cursor + 2 > bytes.length) throw badImage();
      const length = view.getUint16(cursor);
      if (length < 2 || cursor + length > bytes.length) throw badImage();
      if ([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf].includes(marker)) {
        if (length < 8) throw badImage();
        return { width: view.getUint16(cursor + 5), height: view.getUint16(cursor + 3) };
      }
      cursor += length;
    }
    throw badImage();
  }
  if (filename.endsWith('.webp')) {
    if (bytes.length < 25 || view.getUint32(0) !== 0x52494646 || view.getUint32(8) !== 0x57454250 || view.getUint32(4, true) + 8 > bytes.length) throw badImage();
    const kind = view.getUint32(12);
    if (kind === 0x56503858) {
      if (bytes.length < 30) throw badImage();
      if (bytes[20] & 2) throw new Error(`皮肤图片「${filename}」是动画 WebP，仅支持静态图片`);
      return { width: 1 + bytes[24] + (bytes[25] << 8) + (bytes[26] << 16), height: 1 + bytes[27] + (bytes[28] << 8) + (bytes[29] << 16) };
    }
    if (kind === 0x56503820 && bytes.length >= 30 && view.getUint32(23) >>> 8 === 0x9d012a) return { width: view.getUint16(26, true) & 0x3fff, height: view.getUint16(28, true) & 0x3fff };
    if (kind === 0x5650384c && bytes[20] === 0x2f) {
      const bits = view.getUint32(21, true);
      return { width: 1 + (bits & 0x3fff), height: 1 + ((bits >>> 14) & 0x3fff) };
    }
  }
  throw badImage();
}

function mimeOf(path: string): string {
  return ({ png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', wav: 'audio/wav', ogg: 'audio/ogg', mp3: 'audio/mpeg' } as Record<string, string>)[path.split('.').pop()!] ?? 'application/octet-stream';
}

export async function importSkin(file: File): Promise<ImportedSkin> {
  if (!/\.(osk|zip)$/i.test(file.name)) throw new Error('请选择 .osk 或 .zip 皮肤文件');
  if (file.size > SKIN_LIMITS.maxArchiveBytes) throw new Error('皮肤压缩包超过 128 MiB');
  const data = new Uint8Array(await file.arrayBuffer());
  if (data.length > SKIN_LIMITS.maxArchiveBytes) throw new Error('皮肤压缩包超过 128 MiB');
  const entries = readDirectory(data);
  const iniFiles = entries.filter(entry => entry.name === 'skin.ini' || /^[^/]+\/skin\.ini$/.test(entry.name));
  let prefix = '';
  const ini = iniFiles.find(entry => entry.name === 'skin.ini') ?? (iniFiles.length === 1 ? iniFiles[0] : undefined);
  if (iniFiles.length > 1 && !iniFiles.some(entry => entry.name === 'skin.ini')) throw new Error('压缩包包含多个皮肤，请每次导入一个皮肤');
  if (ini) prefix = ini.name.slice(0, -'skin.ini'.length);
  else if (entries.length && entries.every(entry => entry.name.includes('/') && entry.name.split('/')[0] === entries[0].name.split('/')[0])) prefix = `${entries[0].name.split('/')[0]}/`;
  const parsed = parseSkinIni(ini ? strFromU8(decodeEntry(data, ini, SKIN_LIMITS.maxIniBytes)) : null);
  const warnings = [...parsed.warnings];
  const relative = entries.filter(entry => entry.name.startsWith(prefix)).map(entry => ({ ...entry, name: entry.name.slice(prefix.length) }));
  const isDigit = (name: string) => IMAGE.test(name) && new RegExp(`^${parsed.config.hitCirclePrefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}-[0-9](?:@2x)?\\.(?:png|jpe?g|webp)$`).test(name);
  const candidates = relative.filter(entry => ELEMENT.test(entry.name) || SOUND.test(entry.name) || isDigit(entry.name));
  const candidateNames = new Set(candidates.map(entry => entry.name));
  const selected = candidates.filter(entry => !IMAGE.test(entry.name) || entry.name.includes('@2x.') || !candidateNames.has(entry.name.replace(/\.(png|jpe?g|webp)$/, '@2x.$1')));
  if (!selected.length) throw new Error('皮肤中没有可用的 osu!standard 物件图片、数字或游戏音效');
  if (selected.length > SKIN_LIMITS.maxFiles) throw new Error('可用皮肤资源超过 256 个');
  const files: Record<string, Blob> = Object.create(null);
  let total = 0;
  let pixels = 0;
  for (const entry of selected) {
    if (entry.size > SKIN_LIMITS.maxFileBytes || total + entry.size > SKIN_LIMITS.maxSkinBytes) throw new Error('皮肤资源超过单文件 16 MiB 或总计 64 MiB 限制');
    const bytes = decodeEntry(data, entry, Math.min(SKIN_LIMITS.maxFileBytes, SKIN_LIMITS.maxSkinBytes - total));
    total += bytes.length;
    if (IMAGE.test(entry.name)) {
      const { width, height } = skinImageSize(bytes, entry.name);
      pixels += width * height;
      if (!width || !height || width > SKIN_LIMITS.maxImageSide || height > SKIN_LIMITS.maxImageSide || pixels > SKIN_LIMITS.maxImagePixels) throw new Error('皮肤图片超过 4096px 单边或 3200 万总像素限制');
    }
    files[entry.name] = new Blob([bytes], { type: mimeOf(entry.name) });
  }
  const ignored = relative.filter(entry => entry.name !== 'skin.ini' && !candidateNames.has(entry.name));
  if (ignored.length || entries.some(entry => !entry.name.startsWith(prefix))) warnings.push(`已忽略 ${ignored.length + entries.filter(entry => !entry.name.startsWith(prefix)).length} 个非标准物件资源；菜单、HUD、光标、转盘图片及其他模式不应用`);
  if (relative.some(entry => /-\d+(?:@2x)?\.(png|jpe?g|webp)$/.test(entry.name) && !isDigit(entry.name) && !candidateNames.has(entry.name))) warnings.push('动画帧不播放；滑条球仅使用静态图片或第 0 帧');
  warnings.push('仅应用编辑器内支持的静态物件、数字、配色和游戏音效；菜单、HUD、光标、转盘图片与其他模式保持默认');
  return {
    id: crypto.randomUUID(),
    name: parsed.name || cleanLabel(file.name.replace(/\.(osk|zip)$/i, '')) || '自定义皮肤',
    author: parsed.author,
    importedAt: Date.now(),
    config: parsed.config,
    files,
    warnings: [...new Set(warnings)],
  };
}

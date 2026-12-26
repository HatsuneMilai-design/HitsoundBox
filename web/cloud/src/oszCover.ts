import { extractZipEntry, readZipEntries, type ZipEntry } from './zipReader';

function normalizePath(name: string) {
  return name.trim().replace(/\\/g, '/').replace(/^(?:\.?\/)+/, '');
}

function parseBackgroundLine(line: string): string | null {
  const match = /^0\s*,\s*\d+\s*,(?:\s*"([^"]*)"\s*|([^",]*))(?:,|$)/.exec(line.split('//', 1)[0]);
  return match ? normalizePath(match[1] ?? match[2]) || null : null;
}

export function parseOsuTextMetadata(text: string): {
  backgroundFile: string | null;
  title: string | null;
  artist: string | null;
  mapper: string | null;
  difficulty: string | null;
  beatmapsetId: number | null;
  beatmapId: number | null;
  bpm: number | null;
} {
  let section = '';
  let backgroundFile: string | null = null;
  let title = '';
  let titleUnicode = '';
  let artist = '';
  let artistUnicode = '';
  let mapper = '';
  let difficulty = '';
  let beatmapsetId: number | null = null;
  let beatmapId: number | null = null;
  let bpm: number | null = null;

  const lines = text.split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith('//')) continue;
    if (line.startsWith('[') && line.endsWith(']')) {
      section = line.slice(1, -1).trim();
      continue;
    }
    if (section === 'Metadata') {
      const colon = line.indexOf(':');
      if (colon <= 0) continue;
      const key = line.slice(0, colon).trim();
      const val = line.slice(colon + 1).trim();
      if (key === 'Title') title = val;
      else if (key === 'TitleUnicode') titleUnicode = val;
      else if (key === 'Artist') artist = val;
      else if (key === 'ArtistUnicode') artistUnicode = val;
      else if (key === 'Creator') mapper = val;
      else if (key === 'Version') difficulty = val;
      else if (key === 'BeatmapSetID') {
        const n = Number(val);
        if (Number.isSafeInteger(n) && n > 0) beatmapsetId = n;
      } else if (key === 'BeatmapID') {
        const n = Number(val);
        if (Number.isSafeInteger(n) && n > 0) beatmapId = n;
      }
    } else if (section === 'Events' && !backgroundFile) {
      backgroundFile = parseBackgroundLine(line);
    } else if (section === 'TimingPoints' && bpm === null) {
      const parts = line.split(',');
      if (parts.length >= 2) {
        const beatLength = Number(parts[1]);
        const uninherited = parts.length >= 7 ? Number(parts[6]) !== 0 : beatLength > 0;
        if (uninherited && Number.isFinite(beatLength) && beatLength > 0) {
          bpm = Math.round((60000 / beatLength) * 10) / 10;
        }
      }
    }
  }
  return {
    backgroundFile,
    title: (titleUnicode || title) || null,
    artist: (artistUnicode || artist) || null,
    mapper: mapper || null,
    difficulty: difficulty || null,
    beatmapsetId,
    beatmapId,
    bpm,
  };
}

const MAX_OSU_PARSE_BYTES = 2 * 1024 * 1024;
const MAX_COVER_BYTES = 10 * 1024 * 1024;

export function officialCover(setId: number | null | undefined) {
  return setId && setId > 0 ? `https://assets.ppy.sh/beatmaps/${setId}/covers/card.jpg` : null;
}

export function oszBackground(background: string | null, url: string, accessible: boolean, setId: number | null) {
  if (background && background !== url) return background;
  return accessible ? url : officialCover(setId);
}

// Uploads inspect only the directory and .osu files. Read the image itself on demand.
export async function readOszMetadata(bucket: R2Bucket, key: string, mode: 'upload' | 'preview' = 'upload') {
  const entries = await readZipEntries(bucket, key);
  const maps = entries.filter(e => !e.dir && /\.osu$/i.test(e.name));
  const images = new Map<string, ZipEntry>();
  for (const e of entries) {
    if (!e.dir && e.size > 0 && e.size <= MAX_COVER_BYTES && (e.method === 0 || e.method === 8)
        && /\.(?:jpe?g|png|webp|gif|bmp)$/i.test(e.name)) {
      images.set(normalizePath(e.name).toLowerCase(), e);
    }
  }
  let metadata: ReturnType<typeof parseOsuTextMetadata> | null = null;
  let cover: ZipEntry | undefined;
  let image: { bytes: Uint8Array; type: string } | undefined;
  const tried = new Set<ZipEntry>();
  for (const [i, entry] of maps.slice(0, 5).entries()) {
    if (i && !images.size) break;
    if (!entry.size || entry.size > MAX_OSU_PARSE_BYTES) continue;
    let bytes;
    try {
      bytes = await extractZipEntry(bucket, key, entry, MAX_OSU_PARSE_BYTES);
    } catch (error) {
      if (i === 0 && mode === 'upload') throw error;
      continue; // An unreadable optional difficulty must not invalidate an otherwise usable upload.
    }
    const parsed = parseOsuTextMetadata(new TextDecoder().decode(bytes));
    if (i === 0) metadata = parsed;
    if (!parsed.backgroundFile) continue;
    const path = parsed.backgroundFile.toLowerCase();
    const name = normalizePath(entry.name).toLowerCase();
    const dir = name.slice(0, name.lastIndexOf('/') + 1);
    cover = images.get(dir + path) ?? images.get(path);
    if (!cover || tried.has(cover)) continue;
    if (mode === 'upload') break;
    tried.add(cover);
    try {
      const bytes = await extractZipEntry(bucket, key, cover, MAX_COVER_BYTES);
      const type = imageType(cover.name, bytes);
      if (type) {
        image = { bytes, type };
        break;
      }
    } catch {
      // A later difficulty may reference a different, intact image.
    }
  }
  return { metadata, cover, image, difficultyCount: maps.length };
}

export interface CoverRow {
  beatmapset_id: number | null;
  osz_r2_key: string | null;
  osz_expired: number;
  osz_expires_at: number | null;
}

function imageType(name: string, bytes: Uint8Array): string | null {
  const startsWith = (...signature: number[]) => signature.every((v, i) => bytes[i] === v);
  const header = String.fromCharCode(...bytes.subarray(0, 12));
  switch (name.slice(name.lastIndexOf('.') + 1).toLowerCase()) {
    case 'jpg':
    case 'jpeg': return startsWith(0xff, 0xd8, 0xff) ? 'image/jpeg' : null;
    case 'png': return startsWith(0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10) ? 'image/png' : null;
    case 'gif': return /^GIF8[79]a/.test(header) ? 'image/gif' : null;
    case 'bmp': return header.startsWith('BM') ? 'image/bmp' : null;
    case 'webp': return header.startsWith('RIFF') && header.slice(8) === 'WEBP' ? 'image/webp' : null;
    default: return null;
  }
}

export async function serveOszCover(request: Request, bucket: R2Bucket, row: CoverRow | null): Promise<Response> {
  if (row?.osz_r2_key && !row.osz_expired && (row.osz_expires_at === null || row.osz_expires_at > Date.now())) {
    try {
      const { image } = await readOszMetadata(bucket, row.osz_r2_key, 'preview');
      if (image) {
        return new Response(request.method === 'HEAD' ? null : image.bytes, { headers: {
          'Content-Type': image.type,
          'Content-Length': String(image.bytes.byteLength),
          'X-Content-Type-Options': 'nosniff',
          'Cache-Control': 'public, max-age=86400',
        } });
      }
    } catch {
      // Missing or damaged archives still have the same fallback as expired ones.
    }
  }
  const location = officialCover(row?.beatmapset_id);
  if (location) return new Response(null, { status: 302, headers: { Location: location, 'Cache-Control': 'public, max-age=3600' } });
  return new Response(null, { status: 404, headers: { 'Cache-Control': 'public, max-age=300' } });
}

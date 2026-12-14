export interface PublicDesktopRelease {
  version: string;
  notes: string;
  pubDate: string;
  minOs: string;
  arch: string;
  filename: string;
  size: number;
  sha256: string;
  downloadUrl: string;
  latestDownloadUrl: string;
}

let cachedRelease: PublicDesktopRelease | undefined;
let expiresAt = 0;
let inflight: Promise<PublicDesktopRelease | null> | null = null;

export async function fetchLatestDesktopRelease(force = false): Promise<PublicDesktopRelease | null> {
  if (!force && cachedRelease !== undefined && Date.now() < expiresAt) {
    return cachedRelease;
  }
  if (inflight) {
    return inflight;
  }

  inflight = (async () => {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 15_000);
    try {
      const res = await fetch('/api/desktop/latest', {
        method: 'GET',
        signal: controller.signal,
        headers: { Accept: 'application/json' },
      });
      if (!res.ok) {
        return null;
      }
      const data = (await res.json()) as Partial<PublicDesktopRelease> | null;
      if (!data || typeof data.version !== 'string' || typeof data.downloadUrl !== 'string') {
        return null;
      }
      cachedRelease = {
        version: data.version,
        notes: typeof data.notes === 'string' ? data.notes : '',
        pubDate: typeof data.pubDate === 'string' ? data.pubDate : '',
        minOs: typeof data.minOs === 'string' ? data.minOs : 'Windows 10 / 11 (64-bit)',
        arch: typeof data.arch === 'string' ? data.arch : 'x86_64',
        filename: typeof data.filename === 'string' ? data.filename : `HitsoundBox_${data.version}_x64-setup.exe`,
        size: typeof data.size === 'number' ? data.size : 0,
        sha256: typeof data.sha256 === 'string' ? data.sha256 : '',
        downloadUrl: data.downloadUrl,
        latestDownloadUrl:
          typeof data.latestDownloadUrl === 'string' ? data.latestDownloadUrl : '/api/desktop/download',
      };
      expiresAt = Date.now() + 5 * 60_000;
      return cachedRelease;
    } catch {
      return null;
    } finally {
      clearTimeout(timeout);
      inflight = null;
    }
  })();

  return inflight;
}

export function formatReleaseSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '约 9 MB';
  const mb = bytes / (1024 * 1024);
  return `${mb.toFixed(1)} MB`;
}

export function formatReleaseDate(iso: string): string {
  if (!iso) return '刚刚发布';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(d);
}

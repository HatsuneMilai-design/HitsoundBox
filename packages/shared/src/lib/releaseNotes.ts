export const DEFAULT_PUBLIC_RELEASE_NOTES = '优化并修复了部分使用体验。';

export const ADMIN_RELEASE_NOTE_RE =
  /管理后台|管理员|后台管理|管理页|后台修改|后台审核|后台维护|后台分区|后台页面|后台筛选|管理页面|管理入口|超级管理员|超管|审核队列|维护备份/;

export function splitReleaseNoteLines(raw: string | null | undefined): string[] {
  if (typeof raw !== 'string' || !raw.trim()) return [];
  return raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
}

export function isAdminOnlyReleaseNoteLine(line: string): boolean {
  return ADMIN_RELEASE_NOTE_RE.test(line);
}

export interface SeparatedReleaseNotes {
  publicLines: string[];
  adminLines: string[];
  publicNotes: string;
  adminNotes: string;
  hasPublicNotes: boolean;
}

export function separateDesktopReleaseNotes(
  rawNotes: string | null | undefined,
  rawAdminNotes?: string | null,
): SeparatedReleaseNotes {
  const publicLines: string[] = [];
  const adminLines: string[] = [];
  const adminSeen = new Set<string>();

  for (const line of splitReleaseNoteLines(rawNotes)) {
    if (isAdminOnlyReleaseNoteLine(line)) {
      if (!adminSeen.has(line)) {
        adminSeen.add(line);
        adminLines.push(line);
      }
    } else {
      publicLines.push(line);
    }
  }

  for (const line of splitReleaseNoteLines(rawAdminNotes)) {
    if (!adminSeen.has(line)) {
      adminSeen.add(line);
      adminLines.push(line);
    }
  }

  const meaningfulPublicLines =
    adminLines.length > 0 &&
    publicLines.length === 1 &&
    publicLines[0].replace(/^[-•]\s*/, '') === DEFAULT_PUBLIC_RELEASE_NOTES
      ? []
      : publicLines;

  const hasPublicNotes = meaningfulPublicLines.length > 0;
  const publicNotes = hasPublicNotes ? meaningfulPublicLines.join('\n') : DEFAULT_PUBLIC_RELEASE_NOTES;

  return {
    publicLines: hasPublicNotes ? meaningfulPublicLines : [DEFAULT_PUBLIC_RELEASE_NOTES],
    adminLines,
    publicNotes,
    adminNotes: adminLines.join('\n'),
    hasPublicNotes,
  };
}

export const DESKTOP_RELEASE_PREFIX = 'releases/desktop';
export const DESKTOP_LATEST_MANIFEST_KEY = `${DESKTOP_RELEASE_PREFIX}/latest.json`;

export interface DesktopReleaseManifest {
  version: string;
  notes: string;
  adminNotes?: string;
  pubDate: string;
  minOs: string;
  arch: string;
  filename: string;
  size: number;
  sha256: string;
  signature: string;
  r2Key: string;
}

const VERSION_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const FILENAME_RE = /^HitsoundBox_[0-9A-Za-z._-]+\.exe$/;
export const SHA256_RE = /^[a-f0-9]{64}$/;

export function isValidReleaseVersion(version: string): boolean {
  return VERSION_RE.test(version) && version.length <= 48;
}

export function isValidInstallerFilename(filename: string): boolean {
  return FILENAME_RE.test(filename) && !filename.includes('..') && filename.length <= 128;
}

export function releaseInstallerKey(version: string, filename: string): string {
  return `${DESKTOP_RELEASE_PREFIX}/v${version}/${filename}`;
}

export function releaseDownloadPath(version: string, filename: string): string {
  return `/api/desktop/download/v${version}/${encodeURIComponent(filename)}`;
}

export function parseDesktopReleaseManifest(raw: unknown): DesktopReleaseManifest | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const version = typeof obj.version === 'string' ? obj.version.trim() : '';
  const notes = typeof obj.notes === 'string' ? obj.notes : '';
  const adminNotes = typeof obj.adminNotes === 'string' ? obj.adminNotes : '';
  const pubDate = typeof obj.pubDate === 'string' ? obj.pubDate.trim() : '';
  const minOs = typeof obj.minOs === 'string' && obj.minOs.trim() ? obj.minOs.trim() : 'Windows 10 / 11 (64-bit)';
  const arch = typeof obj.arch === 'string' && obj.arch.trim() ? obj.arch.trim() : 'x86_64';
  const filename = typeof obj.filename === 'string' ? obj.filename.trim() : '';
  const size = typeof obj.size === 'number' && Number.isFinite(obj.size) && obj.size > 0 ? Math.floor(obj.size) : 0;
  const sha256 = typeof obj.sha256 === 'string' ? obj.sha256.trim().toLowerCase() : '';
  const signature = typeof obj.signature === 'string' ? obj.signature.trim() : '';
  const expectedKey = releaseInstallerKey(version, filename);
  const r2Key = typeof obj.r2Key === 'string' ? obj.r2Key.trim() : expectedKey;

  if (
    !isValidReleaseVersion(version) ||
    !isValidInstallerFilename(filename) ||
    !pubDate ||
    size <= 0 ||
    !SHA256_RE.test(sha256) ||
    !signature ||
    r2Key !== expectedKey
  ) {
    return null;
  }

  return {
    version,
    notes,
    ...(adminNotes ? { adminNotes } : {}),
    pubDate,
    minOs,
    arch,
    filename,
    size,
    sha256,
    signature,
    r2Key,
  };
}

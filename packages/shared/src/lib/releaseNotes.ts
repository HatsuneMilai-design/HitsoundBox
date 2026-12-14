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

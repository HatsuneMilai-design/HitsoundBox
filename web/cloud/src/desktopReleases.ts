import {
  DESKTOP_LATEST_MANIFEST_KEY,
  SHA256_RE,
  type DesktopReleaseManifest,
  isValidInstallerFilename,
  isValidReleaseVersion,
  parseDesktopReleaseManifest,
  releaseDownloadPath,
  releaseInstallerKey,
  separateDesktopReleaseNotes,
} from '../../src/lib/releaseNotes';
import type { Env } from './env';
import { json, requireRole } from './guards';

export {
  DESKTOP_RELEASE_PREFIX,
  DESKTOP_LATEST_MANIFEST_KEY,
  type DesktopReleaseManifest,
  isValidInstallerFilename,
  isValidReleaseVersion,
  parseDesktopReleaseManifest,
  releaseDownloadPath,
  releaseInstallerKey,
} from '../../src/lib/releaseNotes';

export interface DesktopPublicReleaseInfo {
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

export interface DesktopAdminReleaseInfo extends DesktopPublicReleaseInfo {
  adminNotes: string;
  hasPublicNotes: boolean;
}

async function loadLatestManifest(env: Env): Promise<DesktopReleaseManifest | null> {
  const obj = await env.SOUNDS.get(DESKTOP_LATEST_MANIFEST_KEY);
  if (!obj) return null;
  try {
    const parsed = JSON.parse(await obj.text()) as unknown;
    return parseDesktopReleaseManifest(parsed);
  } catch {
    return null;
  }
}

export function toPublicReleaseInfo(manifest: DesktopReleaseManifest): DesktopPublicReleaseInfo {
  const { publicNotes } = separateDesktopReleaseNotes(manifest.notes, manifest.adminNotes);
  return {
    version: manifest.version,
    notes: publicNotes,
    pubDate: manifest.pubDate,
    minOs: manifest.minOs,
    arch: manifest.arch,
    filename: manifest.filename,
    size: manifest.size,
    sha256: manifest.sha256,
    downloadUrl: releaseDownloadPath(manifest.version, manifest.filename),
    latestDownloadUrl: '/api/desktop/download',
  };
}

export async function apiDesktopLatest(env: Env): Promise<Response> {
  const manifest = await loadLatestManifest(env);
  if (!manifest) {
    return json({ error: '暂未发布桌面客户端安装包' }, 404, { 'Cache-Control': 'no-store' });
  }
  return json(toPublicReleaseInfo(manifest), 200, {
    'Cache-Control': 'public, max-age=60, s-maxage=60',
  });
}

export async function apiAdminDesktopLatest(request: Request, env: Env): Promise<Response> {
  const auth = await requireRole(request, env, 'admin');
  if ('res' in auth) return auth.res;
  const manifest = await loadLatestManifest(env);
  if (!manifest) {
    return json({ error: '暂未发布桌面客户端安装包' }, 404, { 'Cache-Control': 'private, no-store' });
  }
  const sep = separateDesktopReleaseNotes(manifest.notes, manifest.adminNotes);
  const info: DesktopAdminReleaseInfo = {
    ...toPublicReleaseInfo(manifest),
    notes: sep.publicNotes,
    adminNotes: sep.adminNotes,
    hasPublicNotes: sep.hasPublicNotes,
  };
  return json(info, 200, {
    'Cache-Control': 'private, no-store',
  });
}

export async function apiDesktopUpdaterLatest(request: Request, env: Env): Promise<Response> {
  const manifest = await loadLatestManifest(env);
  if (!manifest) {
    return new Response(null, { status: 204, headers: { 'Cache-Control': 'no-store' } });
  }
  const { publicNotes } = separateDesktopReleaseNotes(manifest.notes, manifest.adminNotes);
  const origin = new URL(request.url).origin;
  return json(
    {
      version: manifest.version,
      notes: publicNotes,
      pub_date: manifest.pubDate,
      platforms: {
        'windows-x86_64': {
          signature: manifest.signature,
          url: `${origin}${releaseDownloadPath(manifest.version, manifest.filename)}`,
        },
      },
    },
    200,
    { 'Cache-Control': 'public, max-age=60, s-maxage=60' },
  );
}

export async function apiDesktopDownloadLatest(request: Request, env: Env): Promise<Response> {
  const manifest = await loadLatestManifest(env);
  if (!manifest) {
    return json({ error: '暂未发布桌面客户端安装包' }, 404, { 'Cache-Control': 'no-store' });
  }
  const target = new URL(releaseDownloadPath(manifest.version, manifest.filename), request.url).toString();
  return new Response(null, {
    status: 302,
    headers: {
      Location: target,
      'Cache-Control': 'no-store',
    },
  });
}

export async function apiDesktopDownloadVersion(
  rawVersion: string,
  rawFilename: string,
  serveInstaller: (key: string, downloadName: string) => Promise<Response>,
): Promise<Response> {
  let version = '';
  let filename = '';
  try {
    version = decodeURIComponent(rawVersion).trim();
    filename = decodeURIComponent(rawFilename).trim();
  } catch {
    return json({ error: '无效的下载参数' }, 400);
  }
  if (!isValidReleaseVersion(version) || !isValidInstallerFilename(filename)) {
    return json({ error: '无效的版本号或安装包文件名' }, 400);
  }
  return serveInstaller(releaseInstallerKey(version, filename), filename);
}

export const DESKTOP_FRONTEND_LATEST_MANIFEST_KEY = 'releases/desktop/frontend/latest.json';
const SHELL_VERSION_RE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;

export interface DesktopFrontendOtaManifest {
  bundleVersion: string;
  minShellVersion: string;
  builtForShellVersion?: string;
  pubDate: string;
  notes: string;
  adminNotes?: string;
  filename: string;
  size: number;
  sha256: string;
  signature: string;
  r2Key: string;
}

function validBundle(version: string, filename: string): boolean {
  return /^[0-9A-Za-z][0-9A-Za-z._+-]{0,47}$/.test(version) && !version.includes('..') &&
    /^HitsoundBox-frontend_[0-9A-Za-z._-]+\.zip$/.test(filename) &&
    filename.length <= 128 && !filename.includes('..');
}

function bundleKey(version: string, filename: string): string {
  return `releases/desktop/frontend/v${version}/${filename}`;
}

function validFrontendManifest(raw: unknown): raw is DesktopFrontendOtaManifest {
  if (!raw || typeof raw !== 'object') return false;
  const m = raw as Record<string, unknown>;
  return typeof m.bundleVersion === 'string' && typeof m.filename === 'string' &&
    validBundle(m.bundleVersion, m.filename) && m.r2Key === bundleKey(m.bundleVersion, m.filename) &&
    typeof m.minShellVersion === 'string' && SHELL_VERSION_RE.test(m.minShellVersion) &&
    (m.builtForShellVersion === undefined || (typeof m.builtForShellVersion === 'string' && SHELL_VERSION_RE.test(m.builtForShellVersion))) &&
    typeof m.notes === 'string' && (m.adminNotes === undefined || typeof m.adminNotes === 'string') &&
    typeof m.pubDate === 'string' && Number.isFinite(Date.parse(m.pubDate)) &&
    typeof m.size === 'number' && Number.isSafeInteger(m.size) && m.size > 0 && m.size <= 64 * 1024 * 1024 &&
    typeof m.sha256 === 'string' && SHA256_RE.test(m.sha256) &&
    typeof m.signature === 'string' && m.signature.trim().length > 0;
}

export async function apiDesktopFrontendOtaLatest(request: Request, env: Env): Promise<Response> {
  const obj = await env.SOUNDS.get(DESKTOP_FRONTEND_LATEST_MANIFEST_KEY);
  let manifest: unknown;
  if (obj) {
    const raw = await obj.text();
    try { manifest = JSON.parse(raw); } catch { /* Treat malformed JSON as unpublished. */ }
  }
  if (!validFrontendManifest(manifest)) {
    return new Response(null, { status: 204, headers: { 'Cache-Control': 'no-store' } });
  }
  const { bundleVersion, minShellVersion, builtForShellVersion, pubDate, filename, size, sha256, signature } = manifest;
  const { publicNotes: notes } = separateDesktopReleaseNotes(manifest.notes, manifest.adminNotes);
  const url = new URL(`/api/desktop/frontend/download/v${bundleVersion}/${encodeURIComponent(filename)}`, request.url);
  return json({ bundleVersion, minShellVersion, builtForShellVersion, pubDate, notes, filename, size, sha256, signature, url: url.href },
    200, { 'Cache-Control': 'public, max-age=60, s-maxage=60' });
}

export async function apiDesktopFrontendOtaDownload(
  rawVersion: string, rawFilename: string, serve: (key: string, downloadName: string) => Promise<Response>,
): Promise<Response> {
  let version: string, filename: string;
  try {
    version = decodeURIComponent(rawVersion);
    filename = decodeURIComponent(rawFilename);
  } catch {
    return json({ error: '无效的下载参数' }, 400);
  }
  if (!validBundle(version, filename)) return json({ error: '无效的前端热更包路径' }, 400);
  return serve(bundleKey(version, filename), filename);
}

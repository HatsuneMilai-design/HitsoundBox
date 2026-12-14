// Desktop WebView2 local osu! skin folder integration helper.
// Strictly gated on window.hitsoundboxDesktop.shell.localServer so online browsers never invoke it.

import { getDesktopShell } from './desktopBridge';
import { parseSkinIni } from '../editor/skin/skinImport';
import { SKIN_LIMITS, type ImportedSkin } from '../editor/skin/types';

export interface DesktopLocalSkinSummary {
  key: string;
  folderName: string;
  name: string;
  author: string;
  imageCount: number;
  soundCount: number;
  hasPreviewCircle: boolean;
  hasPreviewOverlay: boolean;
  modifiedMs: number;
}

export interface DesktopLocalSkinsListResponse {
  folder: string;
  configured: boolean;
  autoDetected: boolean;
  exists: boolean;
  skins: DesktopLocalSkinSummary[];
}

export interface DesktopActiveLocalSkinRef {
  folder: string;
  skinKey: string;
  name: string;
}

const ACTIVE_LOCAL_SKIN_STORAGE_KEY = 'hsb.desktopLocalSkin.v1';

export function isDesktopLocalSkinsEnabled(): boolean {
  return Boolean(getDesktopShell()?.localServer);
}

export function loadActiveLocalSkinRef(): DesktopActiveLocalSkinRef | null {
  if (!isDesktopLocalSkinsEnabled() || typeof localStorage === 'undefined') return null;
  try {
    const raw = localStorage.getItem(ACTIVE_LOCAL_SKIN_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<DesktopActiveLocalSkinRef>;
    if (
      typeof parsed?.folder === 'string' &&
      typeof parsed?.skinKey === 'string' &&
      parsed.skinKey.length > 0
    ) {
      return {
        folder: parsed.folder,
        skinKey: parsed.skinKey,
        name: typeof parsed.name === 'string' ? parsed.name : parsed.skinKey,
      };
    }
    return null;
  } catch {
    return null;
  }
}

export function saveActiveLocalSkinRef(ref: DesktopActiveLocalSkinRef): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(ACTIVE_LOCAL_SKIN_STORAGE_KEY, JSON.stringify(ref));
  } catch {
    /* ignore storage quota failures */
  }
}

export function clearActiveLocalSkinRef(): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.removeItem(ACTIVE_LOCAL_SKIN_STORAGE_KEY);
  } catch {
    /* ignore */
  }
}

export function desktopLocalSkinPreviewUrl(
  skinKey: string,
  asset: 'hitcircle' | 'hitcircleoverlay',
  revision?: number,
): string {
  const qs = `skin=${encodeURIComponent(skinKey)}&asset=${asset}${revision ? `&v=${revision}` : ''}`;
  return `/__desktop/local-skins/preview?${qs}`;
}

async function readErrorMessage(res: Response, fallback: string): Promise<string> {
  try {
    const body = (await res.json()) as { error?: unknown };
    if (typeof body?.error === 'string' && body.error.trim()) return body.error.trim();
  } catch {
    /* ignore non-JSON errors */
  }
  return `${fallback}（${res.status}）`;
}

export async function fetchDesktopLocalSkins(): Promise<DesktopLocalSkinsListResponse> {
  const res = await fetch('/__desktop/local-skins/list', { cache: 'no-store' });
  if (!res.ok) {
    throw new Error(await readErrorMessage(res, '读取本地皮肤目录失败'));
  }
  const data = (await res.json()) as Partial<DesktopLocalSkinsListResponse>;
  return {
    folder: typeof data.folder === 'string' ? data.folder : '',
    configured: Boolean(data.configured),
    autoDetected: Boolean(data.autoDetected),
    exists: Boolean(data.exists),
    skins: Array.isArray(data.skins) ? data.skins : [],
  };
}

interface RawBundleFile {
  path: string;
  mime: string;
  offset: number;
  size: number;
}

interface RawBundleHeader {
  key?: string;
  folderName?: string;
  name?: string;
  author?: string;
  skinIni?: string | null;
  warnings?: string[];
  ignoredCount?: number;
  hasAnimations?: boolean;
  files?: RawBundleFile[];
}

export async function fetchDesktopLocalSkinBundle(
  skinKey: string,
  skinId?: string,
): Promise<ImportedSkin> {
  const res = await fetch(
    `/__desktop/local-skins/bundle?skin=${encodeURIComponent(skinKey)}`,
    { cache: 'no-store' },
  );
  if (!res.ok) {
    throw new Error(await readErrorMessage(res, '读取本地皮肤失败'));
  }
  const buf = await res.arrayBuffer();
  if (buf.byteLength < 4) throw new Error('本地皮肤数据格式无效');
  const headerLen = new DataView(buf).getUint32(0, false);
  const payloadStart = 4 + headerLen;
  if (headerLen === 0 || payloadStart > buf.byteLength) {
    throw new Error('本地皮肤数据头损坏');
  }
  const headerText = new TextDecoder().decode(new Uint8Array(buf, 4, headerLen));
  const header = JSON.parse(headerText) as RawBundleHeader;
  const rawFiles = Array.isArray(header.files) ? header.files : [];
  if (!rawFiles.length) throw new Error('本地皮肤中没有可用的 osu!standard 物件图片、数字或游戏音效');
  if (rawFiles.length > SKIN_LIMITS.maxFiles) throw new Error('可用皮肤资源超过 256 个');

  const parsed = parseSkinIni(typeof header.skinIni === 'string' ? header.skinIni : null);
  const files: Record<string, Blob> = Object.create(null);
  let totalBytes = 0;
  for (const entry of rawFiles) {
    if (
      typeof entry.path !== 'string' ||
      !entry.path ||
      typeof entry.offset !== 'number' ||
      typeof entry.size !== 'number' ||
      entry.offset < 0 ||
      entry.size < 0 ||
      entry.size > SKIN_LIMITS.maxFileBytes ||
      payloadStart + entry.offset + entry.size > buf.byteLength
    ) {
      throw new Error('本地皮肤文件索引损坏或超过容量限制');
    }
    totalBytes += entry.size;
    if (totalBytes > SKIN_LIMITS.maxSkinBytes) {
      throw new Error('皮肤资源超过总计 64 MiB 限制');
    }
    const slice = buf.slice(payloadStart + entry.offset, payloadStart + entry.offset + entry.size);
    files[entry.path] = new Blob([slice], {
      type: typeof entry.mime === 'string' && entry.mime ? entry.mime : 'application/octet-stream',
    });
  }

  const warnings: string[] = [...parsed.warnings];
  if (Array.isArray(header.warnings)) {
    for (const w of header.warnings) {
      if (typeof w === 'string' && w.trim()) warnings.push(w.trim());
    }
  }
  if (typeof header.ignoredCount === 'number' && header.ignoredCount > 0) {
    warnings.push(
      `已忽略 ${header.ignoredCount} 个非标准物件资源；菜单、HUD、光标、转盘图片及其他模式不应用`,
    );
  }
  if (header.hasAnimations) {
    warnings.push('动画帧不播放；滑条球仅使用静态图片或第 0 帧');
  }
  warnings.push('仅应用编辑器内支持的静态物件、数字、配色和游戏音效；菜单、HUD、光标、转盘图片与其他模式保持默认');

  const fallbackName =
    (typeof header.name === 'string' && header.name) ||
    (typeof header.folderName === 'string' && header.folderName) ||
    '自定义皮肤';

  return {
    id: skinId ?? `desktop-local:${skinKey}`,
    name: (parsed.name || fallbackName).slice(0, 120),
    author: (parsed.author || (typeof header.author === 'string' ? header.author : '')).slice(0, 120),
    importedAt: Date.now(),
    config: parsed.config,
    files,
    warnings: [...new Set(warnings)],
  };
}

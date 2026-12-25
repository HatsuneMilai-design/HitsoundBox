import { toast } from 'sonner';
import { customSkinActions } from '@/editor/skin/skinManager';
import { checkForAppUpdate } from '@/desktop/updater';
import {
  openLocalBeatmapInEditor,
  openLocalFolder,
} from '@/desktop/tauriApi';
import { emitDesktopHostMessage } from '@/lib/desktopBridge';
import { requestLeave } from '@/lib/leaveGuard';
import type { MascotBeatmapIssue } from '@/editor/beatmap/mascotInspector';
import { useStore } from '@/store';
import type {
  MascotDesktopQuickActionLike,
  MascotLocalBeatmapCardLike,
  MascotLocalSkinCardLike,
} from './mascotInteraction';
import type { MascotMood, MascotPlayableSound, MascotViewName } from './mascotTypes';

export type MascotLocalBeatmapCard = MascotLocalBeatmapCardLike;
export type MascotLocalSkinCard = MascotLocalSkinCardLike;
export type MascotDesktopQuickAction = MascotDesktopQuickActionLike;

export interface DesktopOfflineFallbackResult {
  reply: string;
  mood: MascotMood;
  sweat?: boolean;
  sounds?: MascotPlayableSound[];
  localBeatmaps?: MascotLocalBeatmapCardLike[];
  quickActions?: MascotDesktopQuickActionLike[];
}

export async function runDesktopQuickAction(
  kind: MascotDesktopQuickActionLike['kind'],
  opts: { songsFolder: string; skinsFolder: string },
): Promise<void> {
  if (kind === 'open-beatmaps') {
    useStore.getState().setView('beatmaps');
    return;
  }
  if (kind === 'open-settings') {
    useStore.getState().setView('settings');
    return;
  }
  if (kind === 'check-update') {
    await checkForAppUpdate({ silent: false });
    return;
  }
  if (kind === 'open-songs') {
    if (!opts.songsFolder) {
      toast.info('还没配置 osu! Songs 目录，先去设置里选一下。');
      useStore.getState().setView('settings');
      return;
    }
    await openLocalFolder(opts.songsFolder);
    return;
  }
  if (kind === 'open-skins') {
    if (!opts.skinsFolder) {
      toast.info('还没配置 osu! Skins 目录，先去设置里选一下。');
      useStore.getState().setView('settings');
      return;
    }
    await openLocalFolder(opts.skinsFolder);
    return;
  }
  if (kind === 'open-hitsound') {
    await openLocalFolder('__hitsound__');
    return;
  }
  await openLocalFolder();
}

export async function openLocalBeatmapCardInEditor(card: MascotLocalBeatmapCardLike): Promise<void> {
  try {
    const payload = await openLocalBeatmapInEditor(card.path);
    const openNow = () => {
      useStore.setState({ view: 'editor', modQueueOsuId: null, changelogTargetId: null });
      emitDesktopHostMessage({
        type: 'importLocalFile',
        url: payload.url,
        filename: payload.filename,
        ...(payload.preferredDifficulty ? { preferredDifficulty: payload.preferredDifficulty } : {}),
        ...(payload.localFolderPath ? { localFolderPath: payload.localFolderPath } : {}),
        ...(payload.localSourceFolder ? { localSourceFolder: payload.localSourceFolder, sourceGeneration: payload.sourceGeneration } : {}),
      });
      toast.success(`正在打开「${card.title} [${card.version}]」`);
    };
    if (useStore.getState().view === 'editor') openNow();
    else requestLeave(openNow);
  } catch (err) {
    toast.error(err instanceof Error ? err.message : '打开本地谱面失败');
  }
}

export async function applyLocalSkinCard(card: MascotLocalSkinCardLike): Promise<void> {
  try {
    await customSkinActions.activateDesktopLocalSkin(card.folder, card.key);
    toast.success(`已切换本地皮肤「${card.name}」`);
  } catch (err) {
    toast.error(err instanceof Error ? err.message : '切换本地皮肤失败');
  }
}

/**
 * 仅在云端 /api/mascot/chat 真实离线/网络失败时触发的确定性降级：
 * - 编辑器内展示当前本地自检结果
 * - 其余页面给出离线提示与快捷操作按钮（不再用脆弱中文正则猜指令）
 */
export async function runDesktopOfflineFallback(
  _message: string,
  opts: {
    currentUserId: number | null;
    currentView: MascotViewName;
    songsFolder: string;
    editorIssues: readonly MascotBeatmapIssue[];
    currentDifficulty?: string;
  },
): Promise<DesktopOfflineFallbackResult> {
  if (opts.currentView === 'editor') {
    const diffPrefix = opts.currentDifficulty ? `当前难度「${opts.currentDifficulty}」` : '当前谱面';
    if (opts.editorIssues.length > 0) {
      return {
        reply: `云端暂时离线，本地自检发现${diffPrefix}：${opts.editorIssues.map((i) => i.summary).join('；')}。打开「功能 → 图集工具与自检」可直接修复。`,
        mood: 'speechless',
        sweat: true,
      };
    }
    return {
      reply: `云端暂时离线，不过${diffPrefix}本地自检没发现绿线重叠、超屏、叠物或脱拍问题。`,
      mood: 'happy',
    };
  }

  return {
    reply: '现在连不上云端对话服务（可能是网络离线或服务暂不可用）。你可以点下面快捷按钮使用本地功能。',
    mood: 'speechless',
    sweat: true,
    quickActions: [
      ...(opts.songsFolder
        ? [{ id: 'go-bml', label: '本地谱面库', kind: 'open-beatmaps' as const }]
        : [{ id: 'go-set', label: '设置 Songs 路径', kind: 'open-settings' as const }]),
      { id: 'open-hs', label: 'Hitsound 文件夹', kind: 'open-hitsound' },
    ],
  };
}

import { toast } from 'sonner';
import { checkForAppUpdate } from '@/desktop/updater';
import { openLocalFolder } from '@/desktop/tauriApi';
import { useStore } from '@/store';
import type { MascotDesktopQuickActionKind } from './mascotTypes';

export async function runDesktopQuickAction(
  kind: MascotDesktopQuickActionKind,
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

import { useEffect, useState } from 'react';
import { useDesktopStore } from '@/desktop/desktopStore';
import { getEditorAudioSnapshot, subscribeEditorAudio } from '@/lib/audio/editorAudioBridge';
import { emitDesktopHostMessage } from '@/lib/desktopBridge';
import {
  jumpEditorToMascotIssue,
  openEditorHelpFromMascot,
  openEditorMapsetToolsFromMascot,
  readLiveEditorMascotState,
  subscribeEditorMascotState,
  subscribeMascotSoundEvent,
} from '@/lib/mascotEditorBridge';
import { parseChangelogEntryFromSearch } from '@/lib/changelog';
import { routeFromPath } from '@/lib/route';
import { useStore } from '@/store';
import { runDesktopQuickAction } from './mascotDesktopActions';
import { parseSafeMascotInternalUrl } from './mascotInteraction';
import { MASCOT_ASSETS } from './mascotAssets';
import type { MascotEditorBridgeAdapter, MascotViewName } from './mascotTypes';
import { MascotWidgetCore } from './MascotWidgetCore';

const EDITOR_BRIDGE: MascotEditorBridgeAdapter = {
  readLiveState: readLiveEditorMascotState,
  subscribeState: subscribeEditorMascotState,
  subscribeSoundEvent: subscribeMascotSoundEvent,
  jumpToIssue: jumpEditorToMascotIssue,
  openHelp: openEditorHelpFromMascot,
  openMapsetTools: openEditorMapsetToolsFromMascot,
};

export default function MascotWidget() {
  const view = useStore((s) => s.view);
  const user = useStore((s) => s.user);
  const meChecked = useStore((s) => s.meChecked);
  const desktopSettings = useDesktopStore((s) => s.settings);
  const [editorPlaying, setEditorPlaying] = useState<boolean>(() => getEditorAudioSnapshot().playing);

  useEffect(
    () => subscribeEditorAudio(() => setEditorPlaying(getEditorAudioSnapshot().playing)),
    [],
  );

  return (
    <MascotWidgetCore
      platform="desktop"
      view={view as MascotViewName}
      userId={user?.id ?? null}
      username={user?.username ?? null}
      previousSeenAt={user?.previous_seen_at ?? null}
      meChecked={meChecked}
      assets={MASCOT_ASSETS}
      editorBridge={EDITOR_BRIDGE}
      onNavigateLink={(href) => {
        const url = parseSafeMascotInternalUrl(href);
        if (!url) return;
        if (url.pathname === '/') {
          if (!useStore.getState().setRoute({ view: 'library', viewUserId: null })) return;
          window.history.pushState(null, '', url.pathname + url.search + url.hash);
          useStore.setState((s) => ({ libraryNavigationRevision: s.libraryNavigationRevision + 1 }));
          return;
        }
        const parsedRoute = routeFromPath(url.pathname);
        if (useStore.getState().setRoute(parsedRoute) && parsedRoute.view === 'changelog') {
          const entryId = parseChangelogEntryFromSearch(url.search);
          if (entryId) useStore.setState({ changelogTargetId: entryId });
        }
      }}
      onOpenPageHelp={() => {
        if (view === 'editor' && openEditorHelpFromMascot()) return;
        emitDesktopHostMessage({ type: 'openHelp' });
      }}
      isEditorPlaying={editorPlaying}
      hasSongsFolder={Boolean(desktopSettings.localSongsFolder)}
      onRunDesktopQuickAction={(kind) =>
        runDesktopQuickAction(kind, {
          songsFolder: desktopSettings.localSongsFolder,
          skinsFolder: desktopSettings.localSkinsFolder,
        })
      }
    />
  );
}

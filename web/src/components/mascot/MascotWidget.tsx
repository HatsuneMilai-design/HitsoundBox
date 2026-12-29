import { useEffect, useMemo, useState } from 'react';
import { buildHelpDialogData } from '@/components/HelpButton';
import { HelpDialog } from '@/components/HelpDialog';
import { getEditorAudioSnapshot, subscribeEditorAudio } from '@/lib/audio/editorAudioBridge';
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
import { usePresence } from '@/lib/usePresence';
import { useStore } from '@/store';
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
  const [helpOpen, setHelpOpen] = useState(false);
  const helpPresence = usePresence(helpOpen);
  const [editorPlaying, setEditorPlaying] = useState<boolean>(() => getEditorAudioSnapshot().playing);

  useEffect(
    () => subscribeEditorAudio(() => setEditorPlaying(getEditorAudioSnapshot().playing)),
    [],
  );

  const helpDialogData = useMemo(() => buildHelpDialogData(view), [view]);

  return (
    <>
      <MascotWidgetCore
        platform="web"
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
          setHelpOpen(true);
        }}
        isEditorPlaying={editorPlaying}
      />

      {helpPresence.value && (
        <HelpDialog
          onClose={() => setHelpOpen(false)}
          title={helpDialogData.title}
          intro={helpDialogData.intro}
          sections={helpDialogData.sections}
        />
      )}
    </>
  );
}

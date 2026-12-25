import { useEffect, useMemo, useState } from 'react';
import { buildHelpDialogData } from '@/components/HelpButton';
import { HelpDialog } from '@/components/HelpDialog';
import { editorInputBlocked } from '@/editor/editorModal';
import { isTypingTarget } from '@/editor/input/shortcutManager';
import { mascotChatApi } from '@/lib/api';
import { claimAudition, releaseAudition } from '@/lib/audio/auditionGate';
import { getEditorAudioSnapshot, subscribeEditorAudio } from '@/lib/audio/editorAudioBridge';
import {
  applyEditorMascotEdit,
  clearEditorMascotGeometryPreview,
  inspectEditorCurrentSnapForMascot,
  jumpEditorToMascotIssue,
  openEditorAddSampleFromMascot,
  openEditorHelpFromMascot,
  openEditorMapsetToolsFromMascot,
  previewEditorMascotEdit,
  readEditorMapsetSnapshotForMascot,
  readEditorMascotContextKey,
  readEditorProjectSaveKey,
  readLiveEditorMascotState,
  rollbackEditorMascotEdit,
  subscribeEditorMascotState,
  subscribeMascotSoundEvent,
  switchEditorToObjectsModeFromMascot,
  triggerEditorSaveFromMascot,
} from '@/lib/mascotEditorBridge';
import { usePresence } from '@/lib/usePresence';
import { useStore } from '@/store';
import { navigateMascotLink } from './mascotLinks';
import { MASCOT_ASSETS } from './mascotAssets';
import type { MascotEditorBridgeAdapter, MascotViewName } from './mascotTypes';
import { MascotWidgetCore } from './MascotWidgetCore';

const EDITOR_BRIDGE: MascotEditorBridgeAdapter = {
  readContextKey: readEditorMascotContextKey,
  readProjectSaveKey: readEditorProjectSaveKey,
  inspectCurrentSnap: inspectEditorCurrentSnapForMascot,
  readLiveState: readLiveEditorMascotState,
  subscribeState: subscribeEditorMascotState,
  subscribeSoundEvent: subscribeMascotSoundEvent,
  jumpToIssue: jumpEditorToMascotIssue,
  openHelp: openEditorHelpFromMascot,
  openAddSample: openEditorAddSampleFromMascot,
  openMapsetTools: openEditorMapsetToolsFromMascot,
  readMapsetSnapshot: readEditorMapsetSnapshotForMascot,
  previewEdit: previewEditorMascotEdit,
  applyEdit: applyEditorMascotEdit,
  rollbackEdit: rollbackEditorMascotEdit,
  clearGeometryPreview: clearEditorMascotGeometryPreview,
  switchToObjectsMode: switchEditorToObjectsModeFromMascot,
  triggerSave: triggerEditorSaveFromMascot,
};

const claimMascotAudition = (stopFn: () => void) => claimAudition('mascot-audition', stopFn);
const releaseMascotAudition = () => releaseAudition('mascot-audition');

export default function MascotWidget() {
  const view = useStore((s) => s.view);
  const user = useStore((s) => s.user);
  const meChecked = useStore((s) => s.meChecked);
  const masterVolume = useStore((s) => s.volume);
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
        masterVolume={masterVolume}
        assets={MASCOT_ASSETS}
        editorBridge={EDITOR_BRIDGE}
        chatApi={(body, signal, options) => mascotChatApi(body as Parameters<typeof mascotChatApi>[0], signal, options)}
        onNavigateLink={(href) => {
          navigateMascotLink(href);
        }}
        onOpenPageHelp={() => {
          if (view === 'editor' && openEditorHelpFromMascot()) return;
          setHelpOpen(true);
        }}
        claimAudition={claimMascotAudition}
        releaseAudition={releaseMascotAudition}
        isEditorPlaying={editorPlaying}
        isShortcutBlocked={(target) => editorInputBlocked() || (target instanceof HTMLElement && isTypingTarget(target, '/'))}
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

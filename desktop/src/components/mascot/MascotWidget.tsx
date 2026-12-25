import { useEffect, useMemo, useState } from 'react';
import { useDesktopStore } from '@/desktop/desktopStore';
import { editorInputBlocked } from '@/editor/editorModal';
import { isTypingTarget } from '@/editor/input/shortcutManager';
import { mascotChatApi } from '@/lib/api';
import { claimAudition, releaseAudition } from '@/lib/audio/auditionGate';
import { getEditorAudioSnapshot, subscribeEditorAudio } from '@/lib/audio/editorAudioBridge';
import { emitDesktopHostMessage } from '@/lib/desktopBridge';
import { loadActiveLocalSkinRef } from '@/lib/desktopLocalSkins';
import { useLocalSoundCache } from '@/lib/localSoundCache';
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
import { useStore } from '@/store';
import {
  applyLocalSkinCard,
  openLocalBeatmapCardInEditor,
  runDesktopOfflineFallback,
  runDesktopQuickAction,
} from './mascotDesktopActions';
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
  const desktopBootstrap = useDesktopStore((s) => s.bootstrap);
  const desktopSettings = useDesktopStore((s) => s.settings);
  const desktopAuth = useDesktopStore((s) => s.auth);
  const localSoundCache = useLocalSoundCache();
  const [editorPlaying, setEditorPlaying] = useState<boolean>(() => getEditorAudioSnapshot().playing);

  useEffect(
    () => subscribeEditorAudio(() => setEditorPlaying(getEditorAudioSnapshot().playing)),
    [],
  );

  const cachedSoundCount = useMemo(
    () =>
      Object.values(localSoundCache.cachedUsers).reduce(
        (sum, cat) => sum + (typeof cat.matchedFiles === 'number' ? cat.matchedFiles : 0),
        0,
      ),
    [localSoundCache.cachedUsers],
  );

  const desktopContext = useMemo(
    () => ({
      appVersion: desktopBootstrap?.version ?? null,
      hasSongsFolder: Boolean(desktopSettings.localSongsFolder),
      hasSkinsFolder: Boolean(desktopSettings.localSkinsFolder),
      cachedSoundCount,
      activeSkinName: loadActiveLocalSkinRef()?.name ?? null,
      online: desktopAuth.online,
    }),
    [desktopBootstrap?.version, desktopSettings.localSongsFolder, desktopSettings.localSkinsFolder, cachedSoundCount, desktopAuth.online],
  );

  return (
    <MascotWidgetCore
      platform="desktop"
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
        emitDesktopHostMessage({ type: 'openHelp' });
      }}
      claimAudition={claimMascotAudition}
      releaseAudition={releaseMascotAudition}
      isEditorPlaying={editorPlaying}
      isShortcutBlocked={(target) => editorInputBlocked() || (target instanceof HTMLElement && isTypingTarget(target, '/'))}
      desktopContext={desktopContext}
      hasSongsFolder={Boolean(desktopSettings.localSongsFolder)}
      onRunDesktopQuickAction={(kind) =>
        runDesktopQuickAction(kind, {
          songsFolder: desktopSettings.localSongsFolder,
          skinsFolder: desktopSettings.localSkinsFolder,
        })
      }
      onOpenLocalBeatmap={(card) => openLocalBeatmapCardInEditor(card)}
      onApplyLocalSkin={(card) => applyLocalSkinCard(card)}
      onOfflineFallback={(message, opts) =>
        runDesktopOfflineFallback(message, {
          ...opts,
          songsFolder: desktopSettings.localSongsFolder,
        })
      }
    />
  );
}

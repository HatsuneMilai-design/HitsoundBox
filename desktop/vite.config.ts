import { resolveSharedBareDeps } from '../scripts/vite-shared-deps-plugin.mts';
import path from 'path';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

const LOCAL_BACKEND_PORT = process.env.HSB_LOCAL_PORT || '18473';
const LOCAL_BACKEND_TARGET = `http://127.0.0.1:${LOCAL_BACKEND_PORT}`;

export default defineConfig({
  base: '/',
  clearScreen: false,
  plugins: [resolveSharedBareDeps(__dirname), react()],
  worker: { plugins: () => [resolveSharedBareDeps(__dirname)] },
  server: {
    fs: { allow: [path.resolve(__dirname, '..')] },
    host: '127.0.0.1',
    port: 1420,
    strictPort: true,
    proxy: {
      '/api': { target: LOCAL_BACKEND_TARGET, changeOrigin: false },
      '/sounds': { target: LOCAL_BACKEND_TARGET, changeOrigin: false },
      '/sounds-extra': { target: LOCAL_BACKEND_TARGET, changeOrigin: false },
      '^/community/[^/]+/': { target: LOCAL_BACKEND_TARGET, changeOrigin: false },
      '/samples': { target: LOCAL_BACKEND_TARGET, changeOrigin: false },
      '/__desktop': { target: LOCAL_BACKEND_TARGET, changeOrigin: false },
    },
  },
  resolve: {
    alias: {
      '@shared': path.resolve(__dirname, '../packages/shared/src'),
      '@': path.resolve(__dirname, './src'),
    },
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    target: 'es2022',
    rollupOptions: {
      output: {
        // Keep optional views behind their dynamic imports, keeping shell-shared helpers in app-core
        // so editor-only chunks stay below esbuild's 1 MiB temp-file IPC threshold and never preload on boot.
        manualChunks(id: string) {
          const norm = id.replaceAll('\\', '/');
          if (norm.includes('/node_modules/')) {
            if (/\/(react|react-dom|scheduler)\//.test(norm)) return 'react';
            if (/\/(osu-standard-stable|osu-classes)\//.test(norm)) return 'osu-star-vendor';
            if (/\/(osu-parsers|lzma-js-simple-v2)\//.test(norm)) return 'osu-parser-vendor';
            if (/\/(@radix-ui|lucide-react|sonner|clsx|tailwind-merge|class-variance-authority|zustand|fflate|idb)\//.test(norm)) {
              return 'ui-vendor';
            }
            return;
          }
          if (
            norm.includes('vite/preload-helper') ||
            norm.includes('/src/assets/') ||
            norm.includes('/src/components/ui/') ||
            norm.endsWith('/src/desktop/tauriApi.ts') ||
            norm.endsWith('/src/platform/adapter.ts') ||
            norm.endsWith('/src/store.ts') ||
            norm.endsWith('/src/lib/utils.ts') ||
            norm.endsWith('/src/lib/api.ts') ||
            norm.endsWith('/src/lib/route.ts') ||
            norm.endsWith('/src/lib/safeUrl.ts') ||
            norm.endsWith('/src/lib/usePresence.ts') ||
            norm.endsWith('/src/lib/customCursors.ts') ||
            norm.endsWith('/src/lib/officialStable.ts') ||
            norm.endsWith('/src/lib/builtinDrums.ts') ||
            norm.endsWith('/src/lib/beatmapColors.ts') ||
            norm.endsWith('/src/lib/beatmapDownload.ts') ||
            norm.endsWith('/src/lib/beatmapDownloadHistory.ts') ||
            norm.endsWith('/src/lib/audioCache.ts') ||
            norm.endsWith('/src/lib/sounds/soundLibraryService.ts') ||
            norm.endsWith('/src/lib/audio/wavFallback.ts') ||
            norm.endsWith('/src/lib/audio/musicDucking.ts') ||
            norm.endsWith('/src/lib/audio/auditionGate.ts') ||
            norm.endsWith('/src/lib/audio/peaksCache.ts') ||
            norm.endsWith('/src/lib/audio/analysis.ts') ||
            norm.endsWith('/src/lib/audio/masterBusVolume.ts') ||
            norm.endsWith('/src/lib/audio/peakLimiter.ts') ||
            norm.endsWith('/src/lib/audio/peakLimiterBus.ts') ||
            norm.endsWith('/src/lib/formatEditorTimestamp.ts') ||
            norm.endsWith('/src/lib/soundEntryDrag.ts') ||
            norm.endsWith('/src/workshop/instrumentCatalog.ts') ||
            norm.endsWith('/src/workshop/instrumentSources.ts') ||
            norm.endsWith('/src/workshop/drumCatalog.ts') ||
            norm.endsWith('/src/workshop/drumSources.ts') ||
            norm.endsWith('/src/editor/editorModal.ts') ||
            norm.endsWith('/src/editor/playfield/playfieldRect.ts') ||
            norm.endsWith('/src/editor/playfield/objectSkin.ts') ||
            norm.endsWith('/src/editor/playfield/numberFont.ts') ||
            norm.endsWith('/src/editor/playfield/repeatDimming.ts') ||
            norm.endsWith('/src/editor/skin/skinRenderer.ts') ||
            norm.endsWith('/src/editor/audio/trackPlayer.ts') ||
            norm.endsWith('/src/editor/audio/audioClock.ts') ||
            norm.endsWith('/src/editor/audio/debugAudio.ts') ||
            norm.endsWith('/src/editor/audio/outputBus.ts') ||
            norm.endsWith('/src/editor/audio/timeStretch.ts') ||
            norm.endsWith('/src/editor/cloud/transferApi.ts') ||
            norm.endsWith('/src/editor/cloud/transferInbox.ts') ||
            norm.endsWith('/src/editor/cloud/cloudApi.ts') ||
            norm.endsWith('/src/editor/input/shortcutManager.ts') ||
            norm.endsWith('/src/editor/input/browserShortcutGuard.ts') ||
            norm.endsWith('/src/editor/volume/volumeModel.ts')
          ) {
            return 'app-core';
          }
          if (
            norm.includes('/src/editor/live/') &&
            !norm.endsWith('/liveCanvasOverlay.ts') &&
            !norm.endsWith('/protocol.ts')
          ) {
            return 'editor-live';
          }
          if (
            norm.includes('/src/editor/midi/') &&
            !norm.endsWith('/midiTrack.ts') &&
            !norm.endsWith('/midiMixer.ts') &&
            !norm.endsWith('/midiStore.ts') &&
            !norm.endsWith('/customTimbre.ts') &&
            !norm.endsWith('/pitchDetect.ts')
          ) {
            return 'editor-midi';
          }
          if (
            norm.endsWith('/src/editor/BeatmapFilesWindow.tsx') ||
            norm.endsWith('/src/editor/BeatmapSamplesPanel.tsx') ||
            norm.endsWith('/src/editor/EditorQueuePanel.tsx') ||
            norm.endsWith('/src/editor/TimingPointsPanel.tsx') ||
            norm.endsWith('/src/editor/SongSetupDialog.tsx') ||
            norm.includes('/packages/shared/src/editor/TimingPointsPanel.tsx') ||
            norm.includes('/packages/shared/src/editor/timing/')
          ) {
            return 'editor-panels';
          }
          if (
            norm.endsWith('/src/editor/MapsetToolsDialog.tsx') ||
            norm.endsWith('/src/editor/SendMapDialog.tsx') ||
            norm.endsWith('/src/editor/CloudHistory.tsx') ||
            norm.endsWith('/src/editor/LocalHistory.tsx') ||
            norm.endsWith('/src/editor/helpContent.ts') ||
            norm.endsWith('/src/editor/useProjectOps.ts') ||
            norm.endsWith('/src/editor/useImportExport.ts')
          ) {
            return 'editor-dialogs';
          }
          if (
            (norm.includes('/src/editor/playfield/') &&
              !norm.endsWith('/playfieldRect.ts') &&
              !norm.endsWith('/objectSkin.ts') &&
              !norm.endsWith('/numberFont.ts') &&
              !norm.endsWith('/repeatDimming.ts')) ||
            norm.includes('/src/editor/timeline/') ||
            (norm.includes('/src/editor/hitsound/') && !norm.endsWith('/addSample.ts')) ||
            norm.includes('/src/editor/objects/') ||
            norm.includes('/src/editor/beatmap/') ||
            norm.includes('/src/editor/core/') ||
            norm.includes('/src/editor/history/') ||
            norm.includes('/src/editor/import/') ||
            norm.includes('/src/editor/export/') ||
            norm.includes('/src/editor/persistence/') ||
            norm.endsWith('/src/editor/midi/midiTrack.ts') ||
            norm.endsWith('/src/editor/midi/midiMixer.ts') ||
            norm.endsWith('/src/editor/midi/midiStore.ts') ||
            norm.endsWith('/src/editor/midi/customTimbre.ts') ||
            norm.endsWith('/src/editor/midi/pitchDetect.ts') ||
            norm.endsWith('/src/editor/oszArchive.ts') ||
            norm.endsWith('/src/editor/oszWorker.ts') ||
            norm.endsWith('/src/editor/live/liveCanvasOverlay.ts') ||
            norm.endsWith('/src/editor/live/protocol.ts')
          ) {
            return 'editor-engine';
          }
        },
      },
    },
  },
});

import { resolveSharedBareDeps } from '../scripts/vite-shared-deps-plugin.mts';
import path from "path"
import react from "@vitejs/plugin-react"
import { defineConfig } from "vite"

import { excludeDevOnlyAssets, verifyProductionArtifacts } from "./scripts/devOnlyAssets";
import { emitHeadersFile } from "./scripts/headersFile";

// https://vite.dev/config/
export default defineConfig({
  // 绝对 base（2026-10-08）：页面有了两段式地址（/admin/users、/user/123），相对 base './' 会让浏览器去请求
  // /admin/assets/… → Worker SPA 兜底回 index.html → 模块脚本加载失败、整页空白（tests/viteBase.test.ts）
  base: '/',
  // 正式构建只复制登记的 public 文件；探针／测试谱面留在本地，并检查 JS 中无开发入口。
  // 2026-10-08 安全自检 M7：移除 kimi-plugin-inspect-react（脚手架遗留，README 称仅 dev 生效，
  // 实际生产构建也往 DOM 写 code-path 源码路径）
  // 2026-10-08：移除 @cloudflare/vite-plugin（脚手架遗留：每次构建往 dist/ 写一个名为 my-app 的 wrangler.json，
  // 并在根目录留下部署重定向，根目录误执行 wrangler deploy 会部署出 my-app）。前端是纯静态资源，
  // 由 cloud/ Worker 的 assets 绑定托管；本地 API 由 npm run dev 起的 wrangler dev（8787）提供。
  // emitHeadersFile（2026-10-09 省额度）：静态资源不再经过 Worker，安全头与长缓存写进 dist/_headers（cloud/src/securityHeaders.ts）
  plugins: [resolveSharedBareDeps(__dirname), react(), excludeDevOnlyAssets(), emitHeadersFile(), verifyProductionArtifacts()],
  worker: { plugins: () => [resolveSharedBareDeps(__dirname)] },
  server: {
    fs: { allow: [path.resolve(__dirname, '..')] },
    port: 3000,
    proxy: {
      '/api': { target: 'http://localhost:8787', changeOrigin: false },
      '/sounds': { target: 'http://localhost:8787', changeOrigin: false },
      // Phase 7：编辑器联动社区库音频流（/community/:id/*）与官方 overlay（/sounds-extra/*）。
      // 2026-10-08 页面地址：社区页本身是 /community（由 vite 出页面），只把 /community/<id>/… 音频流转给 Worker。
      '^/community/[^/]+/': { target: 'http://localhost:8787', changeOrigin: false },
      '/sounds-extra': { target: 'http://localhost:8787', changeOrigin: false },
    },
  },
  resolve: {
    alias: {
      '@shared': path.resolve(__dirname, '../packages/shared/src'),
      "@": path.resolve(__dirname, "./src"),
    },
  },
  build: {
    rollupOptions: {
      output: {
        // Keep common vendors and shell-shared helpers separate from editor-only chunks so
        // every unminified chunk stays below esbuild's 1 MiB temp-file IPC threshold while
        // guaranteeing the initial page never preloads editor code.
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
            (norm.includes('/src/editor/playfield/') && !norm.endsWith('/playfieldRect.ts')) ||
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

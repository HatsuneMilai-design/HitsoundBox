import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { pathForRoute, routeFromPath, titleForRoute } from '@/lib/route';
import { fitEditorPopup } from '@/editor/popupViewport';
import {
  emitDesktopHostMessage,
  createWorkshopDraftFlushRequests,
  createEditorFlushRequests,
  respondToEditorFlush,
  getPublicSiteOrigin,
  setDesktopPublicOrigin,
  subscribeDesktopHostMessages,
} from '@/lib/desktopBridge';
import { difficultyColor } from '@/desktop/beatmapColors';
import {
  DEFAULT_BEATMAP_PREFS,
  loadBeatmapLibraryPrefs,
  saveBeatmapLibraryPrefs,
  useDesktopStore,
} from '@/desktop/desktopStore';
import { createLaunchQueue, DEFAULT_CLIENT_SETTINGS, localBeatmapMediaUrl, saveSettings, type BeatmapSetGroup, type LaunchAction } from '@/desktop/tauriApi';
import {
  getSharedShortcutManager,
  notifyShortcutChanges,
  subscribeShortcutChanges,
} from '@/editor/input/shortcutManager';
import { AutosaveScheduler } from '@/editor/persistence/localStore';
import { useStore } from '@/store';

describe('desktop setting writes and startup handoff', () => {
  it('merges independent saves in submission order and keeps a manually chosen folder', async () => {
    const writes = await Promise.all([
      saveSettings({ siteVolume: 37 }),
      saveSettings({ localSongsFolder: 'manual' }),
      saveSettings({ localSongsFolder: 'detected' }, true),
    ]);
    expect(writes[2]).toMatchObject({ localSongsFolder: 'manual', siteVolume: 37 });
    expect(DEFAULT_CLIENT_SETTINGS.performanceMode).toBe(false);
    await saveSettings({ siteVolume: 80, localSongsFolder: '' });
  });

  it('drains once in order when notifications overlap a remount and an active import', async () => {
    const action = (path: string): LaunchAction => ({ kind: 'openFile', path });
    let completeRead!: (actions: LaunchAction[]) => void;
    const take = vi.fn<() => Promise<LaunchAction[]>>()
      .mockImplementationOnce(() => new Promise(resolve => { completeRead = resolve; }))
      .mockResolvedValueOnce([action('three')]).mockResolvedValue([]);
    const queue = createLaunchQueue(take);
    const oldHandler = vi.fn(async () => {});
    const detach = queue.attach(oldHandler);
    queue.wake();
    detach();
    completeRead([action('one'), action('two')]);
    await Promise.resolve();
    expect(oldHandler).not.toHaveBeenCalled();
    let finishFirst!: () => void;
    const seen: LaunchAction[] = [];
    const stop = queue.attach(async item => {
      seen.push(item);
      if (seen.length === 1) await new Promise<void>(resolve => { finishFirst = resolve; });
    });
    queue.wake();
    expect(seen).toEqual([action('one')]);
    finishFirst();
    await vi.waitFor(() => expect(seen).toEqual([action('one'), action('two'), action('three')]));
    expect(take).toHaveBeenCalledTimes(2);
    stop();
  });

  it('invalidates folder-specific selections and totals while preserving library filters', () => {
    const original = useDesktopStore.getState();
    try {
      original.setBeatmapState({ beatmapTotalSets: 9, beatmapSelectedSetKey: 'old', beatmapScanning: true, beatmapQueryText: 'ar>8' });
      original.setSettings({ ...original.settings, localSongsFolder: 'other' });
      expect(useDesktopStore.getState()).toMatchObject({
        beatmapTotalSets: 0, beatmapSelectedSetKey: null, beatmapScanning: false, beatmapQueryText: 'ar>8',
        beatmapFolderGeneration: original.beatmapFolderGeneration + 1,
      });
    } finally {
      useDesktopStore.setState(original);
    }
  });

  it('switches beatmap source, clears search query, preserves filters, and persists source pref', () => {
    const original = useDesktopStore.getState();
    const map = new Map<string, string>();
    const storage = {
      getItem: (k: string) => map.get(k) ?? null,
      setItem: (k: string, v: string) => { map.set(k, v); },
    };
    saveBeatmapLibraryPrefs({ ...DEFAULT_BEATMAP_PREFS, source: 'saved' }, storage);
    expect(loadBeatmapLibraryPrefs(storage).source).toBe('saved');
    map.set('hsb.localBeatmapLibrary.prefs.v1', JSON.stringify({ source: 'invalid', modeFilter: 3 }));
    expect(loadBeatmapLibraryPrefs(storage)).toMatchObject({ source: 'songs', modeFilter: 3 });

    try {
      original.setBeatmapSource('songs');
      original.setBeatmapState({
        beatmapTotalSets: 5,
        beatmapSelectedSetKey: 'set-1',
        beatmapQueryText: 'bpm>=180',
        beatmapModeFilter: 3,
        beatmapStatusFilter: 4,
        beatmapSortBy: 'stars',
      });
      const genBefore = useDesktopStore.getState().beatmapFolderGeneration;
      useDesktopStore.getState().setBeatmapSource('saved');
      expect(useDesktopStore.getState()).toMatchObject({
        beatmapSource: 'saved',
        beatmapQueryText: '',
        beatmapTotalSets: 0,
        beatmapSelectedSetKey: null,
        beatmapModeFilter: 3,
        beatmapStatusFilter: 4,
        beatmapSortBy: 'stars',
        beatmapFolderGeneration: genBefore + 1,
      });

      useDesktopStore.getState().setSettings({
        ...useDesktopStore.getState().settings,
        localSavedSongsFolder: 'D:/CustomSavedSongs',
      });
      expect(useDesktopStore.getState().beatmapFolderGeneration).toBe(genBefore + 2);
    } finally {
      useDesktopStore.setState(original);
    }
  });
});

describe('desktop routing', () => {
  it('supports desktop-native beatmaps and settings routes alongside web & live routes', () => {
    expect(routeFromPath('/beatmaps')).toEqual({ view: 'beatmaps', viewUserId: null });
    expect(routeFromPath('/settings')).toEqual({ view: 'settings', viewUserId: null });
    expect(routeFromPath('/l/k7m3x9')).toEqual({
      view: 'editor',
      viewUserId: null,
      liveRoomCode: 'k7m3x9',
    });

    expect(pathForRoute({ view: 'beatmaps', viewUserId: null })).toBe('/beatmaps');
    expect(pathForRoute({ view: 'settings', viewUserId: null })).toBe('/settings');
    expect(pathForRoute({ view: 'editor', viewUserId: null, liveRoomCode: 'k7m3x9' })).toBe(
      '/l/k7m3x9',
    );
    expect(titleForRoute({ view: 'beatmaps', viewUserId: null })).toBe('本地谱面库 - HitsoundBox');
    expect(titleForRoute({ view: 'settings', viewUserId: null })).toBe('设置 - HitsoundBox');
  });
});

describe('desktop in-process bridge & media URL helpers', () => {
  it('delivers and queues host messages by type', async () => {
    const received: string[] = [];
    emitDesktopHostMessage({ type: 'importLocalFile', filename: 'queued.osz' });

    const unsub = subscribeDesktopHostMessages(
      (msg) => {
        if (typeof msg.filename === 'string') received.push(msg.filename);
      },
      ['importLocalFile'],
    );
    await Promise.resolve();
    expect(received).toEqual(['queued.osz']);

    emitDesktopHostMessage({ type: 'importLocalFile', filename: 'live.osz' });
    expect(received).toEqual(['queued.osz', 'live.osz']);
    unsub();
  });

  it('encodes local beatmap media URLs safely with optional thumbnail width', () => {
    const url = localBeatmapMediaUrl('D:/osu!/Songs/123 Map/bg #1.jpg');
    expect(url).toBe('/__desktop/local-beatmap-media?path=D%3A%2Fosu!%2FSongs%2F123%20Map%2Fbg%20%231.jpg');

    const thumbUrl = localBeatmapMediaUrl('D:/osu!/Songs/123 Map/bg #1.jpg', 256);
    expect(thumbUrl).toBe(
      '/__desktop/local-beatmap-media?path=D%3A%2Fosu!%2FSongs%2F123%20Map%2Fbg%20%231.jpg&w=256',
    );
  });

  it('normalizes desktop public site origin and skips queuing transient hostDeactivated messages', async () => {
    try {
      setDesktopPublicOrigin('https://custom.hitsoundbox.com///');
      expect(getPublicSiteOrigin()).toBe('https://custom.hitsoundbox.com');

      setDesktopPublicOrigin('javascript:alert(1)');
      expect(getPublicSiteOrigin()).toBe('https://hitsoundbox.com');
    } finally {
      setDesktopPublicOrigin(null);
    }

    const received: string[] = [];
    emitDesktopHostMessage({ type: 'hostDeactivated' });
    const unsub = subscribeDesktopHostMessages(
      (msg) => {
        if (typeof msg.type === 'string') received.push(msg.type);
      },
      ['hostDeactivated'],
    );
    await Promise.resolve();
    expect(received).toEqual([]);
    unsub();
  });
});

describe('osu! star-rating spectrum colors', () => {
  it('computes expected boundary and null difficulty colors', () => {
    expect(difficultyColor(null)).toBe('#514958');
    expect(difficultyColor(0.05)).toBe('#aaaaaa');
    expect(difficultyColor(10.5)).toBe('#18158e');
    expect(difficultyColor(4.9)).toMatch(/^rgb\(/);
  });
});

describe('local beatmap library browsing state persistence', () => {
  it('saves and loads valid filter/sort prefs and falls back on corrupt data', () => {
    const backing = new Map<string, string>();
    const storage = {
      getItem: (k: string) => backing.get(k) ?? null,
      setItem: (k: string, v: string) => {
        backing.set(k, v);
      },
    };

    expect(loadBeatmapLibraryPrefs(storage)).toEqual(DEFAULT_BEATMAP_PREFS);

    saveBeatmapLibraryPrefs({ source: 'songs', modeFilter: 0, statusFilter: 4, sortBy: 'stars' }, storage);
    expect(loadBeatmapLibraryPrefs(storage)).toEqual({
      source: 'songs',
      modeFilter: 0,
      statusFilter: 4,
      sortBy: 'stars',
      myMapsOnly: false,
    });

    backing.set('hsb.localBeatmapLibrary.prefs.v1', '{invalid-json');
    expect(loadBeatmapLibraryPrefs(storage)).toEqual(DEFAULT_BEATMAP_PREFS);

    backing.set(
      'hsb.localBeatmapLibrary.prefs.v1',
      JSON.stringify({ modeFilter: 99, statusFilter: 99, sortBy: 'unknown' }),
    );
    expect(loadBeatmapLibraryPrefs(storage)).toEqual(DEFAULT_BEATMAP_PREFS);
  });

  it('retains local beatmap filters, sort, query and selection in desktopStore', () => {
    useDesktopStore.getState().setBeatmapState({
      beatmapModeFilter: 3,
      beatmapStatusFilter: 7,
      beatmapSortBy: 'bpm',
      beatmapQueryText: 'ar>=9',
      beatmapExpandedSets: ['set-1'],
      beatmapSelectedSetKey: 'set-1',
      beatmapSelectedDiffPath: 'D:/Songs/set-1/diff.osu',
    });

    const s = useDesktopStore.getState();
    expect(s.beatmapModeFilter).toBe(3);
    expect(s.beatmapStatusFilter).toBe(7);
    expect(s.beatmapSortBy).toBe('bpm');
    expect(s.beatmapQueryText).toBe('ar>=9');
    expect(s.beatmapExpandedSets).toEqual(['set-1']);
    expect(s.beatmapSelectedSetKey).toBe('set-1');
    expect(s.beatmapSelectedDiffPath).toBe('D:/Songs/set-1/diff.osu');
  });

  it('appends paginated beatmap sets without duplicating setKeys', () => {
    const makeGroup = (setKey: string): BeatmapSetGroup => ({
      setKey,
      maxStars: 5.0,
      addedMs: 1000,
      modifiedMs: 2000,
      representative: {
        relativePath: `${setKey}/a.osu`,
        path: `D:/Songs/${setKey}/a.osu`,
        audioPath: `D:/Songs/${setKey}/audio.mp3`,
        backgroundPath: `D:/Songs/${setKey}/bg.jpg`,
        folder: `D:/Songs/${setKey}`,
        setKey,
        title: setKey,
        titleUnicode: setKey,
        artist: 'Artist',
        artistUnicode: 'Artist',
        creator: 'Mapper',
        version: 'Hard',
        source: '',
        tags: '',
        beatmapId: 1,
        setId: 1,
        mode: 0,
        ar: 9,
        cs: 4,
        od: 8,
        hp: 6,
        bpm: 180,
        bpmMin: 180,
        bpmMax: 180,
        lengthSeconds: 120,
        drainSeconds: 110,
        addedMs: 1000,
        modifiedMs: 2000,
        hasModified: true,
        stars: 5.0,
        statusCode: 4,
        played: false,
      },
      coverDiff: {} as never,
      defaultDifficulty: {} as never, difficultyCount: 1, previewStars: [5], previewVersions: ['Hard'],
    });
    const g1 = makeGroup('set-a');
    g1.coverDiff = g1.representative;
    g1.defaultDifficulty = g1.representative;
    const g2 = makeGroup('set-b');
    g2.coverDiff = g2.representative;
    g2.defaultDifficulty = g2.representative;

    useDesktopStore.getState().setBeatmapState({ beatmapSets: [g1], beatmapTotalSets: 2, beatmapTotalDiffs: 2 });
    useDesktopStore.getState().appendBeatmapPage([g1, g2], 2, 2, 7, true);

    const state = useDesktopStore.getState();
    expect(state.beatmapSets.map((g) => g.setKey)).toEqual(['set-a', 'set-b']);
    expect(state.beatmapTotalSets).toBe(2);
    expect(state.beatmapRevision).toBe(7);
    expect(state.beatmapDbReady).toBe(true);
  });
});

describe('global desktop shortcuts modal & shared manager', () => {
  it('toggles shortcutsModalOpen independently and notifies shared manager listeners', () => {
    expect(useDesktopStore.getState().shortcutsModalOpen).toBe(false);
    useDesktopStore.getState().setShortcutsModalOpen(true);
    expect(useDesktopStore.getState().shortcutsModalOpen).toBe(true);
    useDesktopStore.getState().setShortcutsModalOpen(false);
    expect(useDesktopStore.getState().shortcutsModalOpen).toBe(false);

    const a = getSharedShortcutManager();
    const b = getSharedShortcutManager();
    expect(a).toBe(b);

    let hits = 0;
    const unsub = subscribeShortcutChanges(() => {
      hits += 1;
    });
    notifyShortcutChanges();
    expect(hits).toBe(1);
    unsub();
    notifyShortcutChanges();
    expect(hits).toBe(1);
  });
});

describe('home recommendations cache across desktop view switches', () => {
  it('preserves ready home recommendations across editor/workshop/beatmaps switches and clears for profile', () => {
    const sampleRec = {
      id: 42,
      beatmapset_id: 123456,
      beatmap_id: null,
      title: 'Test Song',
      title_unicode: 'Test Song',
      artist: 'Artist',
      artist_unicode: 'Artist',
      creator: 'Mapper',
      cover_url: '',
      preview_url: '',
      comment: null,
      created_at: '2026-01-01T00:00:00Z',
      user_id: 1,
      username: 'tester',
      avatar_url: '',
      osu_id: 1001,
    };

    useStore.setState({
      view: 'library',
      viewUserId: null,
      user: {
        id: 1,
        osu_id: 1001,
        username: 'tester',
        avatar_url: '',
        role: 'user',
        status: 'active',
      } as never,
    });
    useStore.setState({
      recommendations: [sampleRec as never],
      recommendationsStatus: 'ready',
      recommendationsError: null,
    });

    // Switch library -> editor -> beatmaps -> library: ready home recommendations stay cached
    useStore.getState().setView('editor');
    expect(useStore.getState().recommendationsStatus).toBe('ready');
    expect(useStore.getState().recommendations).toHaveLength(1);

    useStore.getState().setView('beatmaps');
    expect(useStore.getState().recommendationsStatus).toBe('ready');
    expect(useStore.getState().recommendations).toHaveLength(1);

    useStore.getState().setView('library');
    expect(useStore.getState().recommendationsStatus).toBe('ready');
    expect(useStore.getState().recommendations).toHaveLength(1);

    // Switch library -> profile: scope changes to user profile so home recs must clear
    useStore.getState().setView('profile');
    expect(useStore.getState().recommendationsStatus).toBe('idle');
    expect(useStore.getState().recommendations).toHaveLength(0);
  });
});

describe('desktop popup positioning and custom cursor capture regressions', () => {
  it('converts viewport-clamped popups into fixed containing-block coordinates without right-edge overflow', () => {
    const viewport = { left: 0, top: 0, width: 1280, height: 720, layoutHeight: 720 };
    const anchor = { left: 1020, top: 34, bottom: 70, width: 125 };
    const cb = { left: 64, top: 32, bottom: 720 };

    const below = fitEditorPopup(anchor, viewport, 332, cb);
    expect(below.side).toBe('below');
    expect(cb.left + below.left + below.width).toBe(1280 - 8);
    expect(cb.top + below.top!).toBe(74);

    const lowAnchor = { left: 1020, top: 640, bottom: 676, width: 125 };
    const above = fitEditorPopup(lowAnchor, viewport, 332, cb);
    expect(above.side).toBe('above');
    expect(cb.left + above.left + above.width).toBe(1280 - 8);
    expect(cb.bottom - above.bottom!).toBe(636);
  });

  it('does not leave permanent will-change: transform on idle .hsb-stage-slot', () => {
    const css = readFileSync(resolve(__dirname, '../src/desktop/DesktopShell.css'), 'utf8');
    const baseRule = css.match(/\.hsb-stage-slot\s*\{[^}]*\}/)?.[0] ?? '';
    expect(baseRule).not.toContain('will-change');
    expect(css).toMatch(/\.hsb-stage-slot\.is-entering,\s*\.hsb-stage-slot\.is-exiting\s*\{[^}]*will-change:\s*transform,\s*opacity/);
  });

  it('uses hardware CSS cursors without cursor:none software lag and tracks click events in capture phase', () => {
    const wrapperSrc = readFileSync(resolve(__dirname, '../src/desktop/CustomCursor.tsx'), 'utf8');
    const layerSrc = readFileSync(resolve(__dirname, '../src/components/CustomCursorLayer.tsx'), 'utf8');
    const cursorLibSrc = readFileSync(resolve(__dirname, '../../packages/shared/src/lib/customCursors.ts'), 'utf8');
    const desktopCss = readFileSync(resolve(__dirname, '../src/desktop/CustomCursor.css'), 'utf8');
    const sharedCss = readFileSync(resolve(__dirname, '../../packages/shared/src/styles/customCursors.css'), 'utf8');
    expect(wrapperSrc).toContain('CustomCursorLayer');
    expect(desktopCss).not.toContain('cursor: none');
    expect(sharedCss).not.toContain('cursor: none');
    expect(sharedCss).toContain('var(--hsb-cursor-default');
    expect(sharedCss).toContain('var(--hsb-cursor-hover');
    expect(sharedCss).toContain('var(--hsb-cursor-pressed');
    expect(sharedCss).toContain('var(--hsb-cursor-ew');
    expect(sharedCss).toContain('var(--hsb-cursor-ns');
    expect(cursorLibSrc).toContain('data:image/svg+xml,');
    expect(layerSrc).toMatch(/addEventListener\('pointerdown',\s*onPointerDown,\s*\{\s*capture:\s*true/);
    expect(layerSrc).toMatch(/addEventListener\('pointerup',\s*onPointerUp,\s*\{\s*capture:\s*true/);
    expect(layerSrc).toMatch(/addEventListener\('pointercancel',\s*onPointerUp,\s*\{\s*capture:\s*true/);
  });

  it('cancels pending AutosaveScheduler timers without disposing future saves', () => {
    vi.useFakeTimers();
    try {
      const save = vi.fn();
      const scheduler = new AutosaveScheduler(save, 600);
      scheduler.trigger();
      expect(scheduler.pending).toBe(true);
      scheduler.cancel();
      expect(scheduler.pending).toBe(false);
      vi.advanceTimersByTime(1000);
      expect(save).not.toHaveBeenCalled();

      scheduler.trigger();
      expect(scheduler.pending).toBe(true);
      scheduler.flush();
      expect(save).toHaveBeenCalledTimes(1);
      scheduler.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it('reports delivery status and treats close-flush host messages as ephemeral', async () => {
    expect(emitDesktopHostMessage({ type: 'flushBeforeClose', save: false })).toBe(false);
    expect(emitDesktopHostMessage({ type: 'flushWorkshopDraft' })).toBe(false);

    const lateReceived: string[] = [];
    const unsubLate = subscribeDesktopHostMessages(
      (msg) => {
        if (typeof msg.type === 'string') lateReceived.push(msg.type);
      },
      ['flushBeforeClose', 'flushWorkshopDraft'],
    );
    await Promise.resolve();
    expect(lateReceived).toEqual([]);

    expect(emitDesktopHostMessage({ type: 'flushBeforeClose', save: false })).toBe(true);
    expect(emitDesktopHostMessage({ type: 'flushWorkshopDraft' })).toBe(true);
    expect(lateReceived).toEqual(['flushBeforeClose', 'flushWorkshopDraft']);
    unsubLate();
  });

  it('keeps discard exit status separated from save status and responds to flushWorkshopDraft in background', () => {
    const shellSrc = readFileSync(resolve(__dirname, '../src/desktop/DesktopShell.tsx'), 'utf8');
    const exitOverlaySrc = readFileSync(resolve(__dirname, '../src/desktop/DesktopExitOverlay.tsx'), 'utf8');
    const updateSrc = readFileSync(resolve(__dirname, '../src/desktop/UpdateModal.tsx'), 'utf8');
    const workshopSrc = readFileSync(resolve(__dirname, '../src/pages/WorkshopPage.tsx'), 'utf8');
    const editorSrc = readFileSync(resolve(__dirname, '../src/editor/EditorView.tsx'), 'utf8');

    expect(shellSrc).toContain("setClosingAction(saveBeforeClose ? 'save' : 'discard')");
    expect(exitOverlaySrc).toContain("closingAction === 'discard' ? '退出中…' : '不保存退出'");
    expect(exitOverlaySrc).toContain("closingAction === 'save' ? '保存中…' : '保存并退出'");

    expect(updateSrc).toContain("startInstallFlow('discard')");
    expect(updateSrc).toContain("startInstallFlow('save')");
    expect(updateSrc).toContain('setFlushAction(mode)');
    expect(updateSrc).toContain("flushAction === 'discard' ? '准备中…' : '不保存直接更新'");
    expect(updateSrc).toContain("flushAction === 'save' ? '保存中…' : '保存并安装更新'");

    expect(workshopSrc).toMatch(/useEffect\(\(\) => \{\s*return subscribeDesktopHostMessages\(\(msg\) => \{\s*if \(msg\.type === 'flushWorkshopDraft'\)/);
    expect(editorSrc).toContain('autosaveRef.current?.cancel()');
    expect(editorSrc).toContain('await discardUnsavedRef.current()');
  });

  it('supports all 11 standard osu! beat divisors and custom divisor fallback', async () => {
    const { EDITOR_DIVISORS, stepDivisor } = await import('@/editor/timeline/grid');
    const { DIVISOR_OPTIONS, divisorOptionsFor } = await import('@/editor/toolbarLayout');

    expect([...EDITOR_DIVISORS]).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 12, 16]);
    expect(DIVISOR_OPTIONS.map((o) => o.value)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 12, 16]);
    expect(stepDivisor(4, 1)).toBe(5);
    expect(stepDivisor(6, 1)).toBe(7);
    expect(stepDivisor(8, 1)).toBe(9);
    expect(stepDivisor(10, -1)).toBe(9);
    expect(divisorOptionsFor(4)).toBe(DIVISOR_OPTIONS);
    expect(divisorOptionsFor(24).map((o) => o.value)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 12, 16, 24]);
  });

  it('blocks desktop Esc exit overlay when modals/popovers are active and deselects editor objects in one Esc', async () => {
    const { hasBlockingOverlayForDesktopEscape } = await import('@/desktop/desktopExitGuard');
    const baseState = {
      exitPromptOpen: false,
      closingInProgress: false,
      shortcutsModalOpen: false,
      loginModalOpen: false,
      updateModalOpen: false,
    };

    expect(hasBlockingOverlayForDesktopEscape(baseState, null)).toBe(false);
    expect(hasBlockingOverlayForDesktopEscape({ ...baseState, exitPromptOpen: true }, null)).toBe(true);
    expect(hasBlockingOverlayForDesktopEscape({ ...baseState, updateModalOpen: true }, null)).toBe(true);
    expect(
      hasBlockingOverlayForDesktopEscape(baseState, {
        querySelector: (sel: string) => (sel.includes('[data-hsb-select-content]') ? ({} as Element) : null),
      }),
    ).toBe(true);

    const editorSrc = readFileSync(resolve(__dirname, '../src/editor/EditorView.tsx'), 'utf8');
    expect(editorSrc).toMatch(/if \(selection\.size > 0\) \{\s*e\.preventDefault\(\);\s*selection\.clear\(\);\s*\}/);
    expect(editorSrc).toContain('return false;');
  });
});

it('blocks close and update without matching successful workshop persistence', async () => {
  vi.useFakeTimers();
  const requests = createWorkshopDraftFlushRequests();
  expect(await requests.request()).toBe(false);
  const ids: string[] = [];
  const unsubscribe = subscribeDesktopHostMessages(msg => { ids.push(String(msg.requestId)); }, ['flushWorkshopDraft']);
  try {
    const failed = requests.request();
    requests.acknowledge(ids[0], false);
    expect(await failed).toBe(false);
    const expired = requests.request();
    await vi.advanceTimersByTimeAsync(4001);
    expect(await expired).toBe(false);
    const next = requests.request();
    let settled = false;
    void next.then(() => { settled = true; });
    requests.acknowledge(ids[1], true);
    await Promise.resolve();
    expect(settled).toBe(false);
    requests.acknowledge(ids[2], true);
    expect(await next).toBe(true);
  } finally { unsubscribe(); vi.useRealTimers(); }
});

it('matches numeric editor replies across concurrent saves, timeout and a new request', async () => {
  vi.useFakeTimers();
  const requests = createEditorFlushRequests();
  const messages: { requestId?: unknown; save?: unknown }[] = [];
  expect(await requests.request(true)).toBe(false);
  expect(await requests.request(false)).toBe(true);
  const unsubscribe = subscribeDesktopHostMessages(msg => { messages.push(msg as { requestId?: unknown; save?: unknown }); }, ['flushBeforeClose']);
  try {
    const expired = requests.request(true);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(await expired).toBe(false);
    const saving = requests.request(true);
    const discarding = requests.request(false);
    const [old, save, discard] = messages;
    expect(save).toMatchObject({ save: true, requestId: expect.any(Number) });
    expect(discard.save).toBe(false);
    expect(new Set(messages.map(m => m.requestId)).size).toBe(3);
    let settled = false;
    void saving.then(() => { settled = true; });
    for (const invalid of [undefined, old.requestId, String(save.requestId)]) requests.acknowledge(invalid, true);
    requests.acknowledge(discard.requestId, true);
    expect(await discarding).toBe(true);
    expect(settled).toBe(false);
    requests.acknowledge(save.requestId, 'true');
    expect(await saving).toBe(false);
  } finally { unsubscribe(); vi.useRealTimers(); }
});

it('echoes the original editor request ID after asynchronous saving or discard', async () => {
  const postMessage = vi.fn();
  vi.stubGlobal('window', { hitsoundboxDesktop: { postMessage } });
  const flush = vi.fn<(save: boolean) => Promise<boolean>>();
  try {
    for (const requestId of [undefined, '7', NaN]) {
      await respondToEditorFlush({ type: 'flushBeforeClose', requestId, save: true }, flush);
    }
    expect(flush).not.toHaveBeenCalled();
    expect(postMessage).not.toHaveBeenCalled();
    let finish!: (ok: boolean) => void;
    flush.mockImplementationOnce(() => new Promise(r => { finish = r; })).mockRejectedValueOnce(new Error('discard failed'));
    const saving = respondToEditorFlush({ type: 'flushBeforeClose', requestId: 7, save: true }, flush);
    await respondToEditorFlush({ type: 'flushBeforeClose', requestId: 8, save: false }, flush);
    finish(true);
    await saving;
    expect(flush.mock.calls).toEqual([[true], [false]]);
    expect(postMessage.mock.calls).toEqual([
      [{ type: 'flushBeforeCloseDone', requestId: 8, ok: false }],
      [{ type: 'flushBeforeCloseDone', requestId: 7, ok: true }],
    ]);
  } finally { vi.unstubAllGlobals(); }
});

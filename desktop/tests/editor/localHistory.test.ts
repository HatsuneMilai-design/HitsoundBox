import { createRequire } from 'node:module';
import { createElement, useEffect } from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { EditorBeatmap } from '@/editor/beatmap/editorBeatmap';
import { createEmptyBeatmapData } from '@/editor/beatmap/types';
import { EditorHistory } from '@/editor/history/history';
import { LocalHistory, type LocalHistoryProps } from '@/editor/LocalHistory';
import { createMemoryBackend, EditorProjectStore, ProjectAssetStore, type StoredProject } from '@/editor/persistence/localStore';
import { useProjectOps, type ProjectOpsDeps } from '@/editor/useProjectOps';

const { JSDOM } = createRequire(new URL('../../../web/package.json', import.meta.url))('jsdom') as {
  JSDOM: new (html: string, opts?: { url?: string }) => {
    window: Window & typeof globalThis;
  };
};

let dom: { window: Window & typeof globalThis };
let prevWindow: unknown;
let prevDocument: unknown;
let prevNavigator: unknown;
let prevHTMLElement: unknown;

const confirmDialogMock = vi.fn();
vi.mock('@/components/ui/confirm-dialog', () => ({
  confirmDialog: (...args: unknown[]) => confirmDialogMock(...args),
}));

vi.mock('sonner', () => ({
  toast: {
    info: vi.fn(),
    success: vi.fn(),
    error: vi.fn(),
    warning: vi.fn(),
  },
}));

beforeAll(() => {
  dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost' });
  prevWindow = (globalThis as Record<string, unknown>).window;
  prevDocument = (globalThis as Record<string, unknown>).document;
  prevNavigator = (globalThis as Record<string, unknown>).navigator;
  prevHTMLElement = (globalThis as Record<string, unknown>).HTMLElement;
  Object.defineProperty(globalThis, 'window', { value: dom.window, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'document', { value: dom.window.document, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'navigator', { value: dom.window.navigator, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLElement', { value: dom.window.HTMLElement, configurable: true, writable: true });
  if (!URL.createObjectURL) {
    Object.defineProperty(URL, 'createObjectURL', { value: () => 'blob:mock', configurable: true });
    Object.defineProperty(URL, 'revokeObjectURL', { value: () => {}, configurable: true });
  } else {
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:mock');
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
  }
});

afterAll(async () => {
  await new Promise((r) => setTimeout(r, 10));
  (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = false;
  Object.defineProperty(globalThis, 'window', { value: prevWindow, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'document', { value: prevDocument, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'navigator', { value: prevNavigator, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLElement', { value: prevHTMLElement, configurable: true, writable: true });
  dom.window.close();
});

beforeEach(() => {
  confirmDialogMock.mockReset();
  document.body.innerHTML = '';
});

function makeProject(id: string, name: string, updatedAt: number, cloudSyncedAt?: number): StoredProject {
  const beatmap = createEmptyBeatmapData();
  beatmap.metadata.title = name;
  return {
    id,
    version: 1,
    name,
    beatmap,
    formatVersion: 14,
    sampleMap: {},
    audioRef: null,
    embeddedSamples: [],
    difficultySet: null,
    createdAt: updatedAt - 1000,
    updatedAt,
    ...(cloudSyncedAt !== undefined ? { cloudSyncedAt } : {}),
  };
}

function mountOps(overrides: Partial<ProjectOpsDeps> & { projectStore: EditorProjectStore; assetStore: ProjectAssetStore }) {
  const beatmap = new EditorBeatmap(createEmptyBeatmapData());
  const history = new EditorHistory(beatmap);
  const projectIdRef = { current: 'p-current' as string | null };
  const createdAtRef = { current: 1000 as number | null };
  const sampleMapRef = { current: {} as Record<string, string> };
  const embeddedNamesRef = { current: [] as string[] };
  const extraFilesRef = { current: [] as string[] };
  const difficultySetRef = { current: null };
  const setCurrentProjectId = vi.fn((v: string | null) => { projectIdRef.current = v; });
  const setDirty = vi.fn();

  const deps: ProjectOpsDeps = {
    beatmap,
    derived: { formatVersion: 14, setFormatVersion: vi.fn() } as unknown as ProjectOpsDeps['derived'],
    player: {
      clock: { currentTime: 0, pause: vi.fn(), seek: vi.fn() },
      unload: vi.fn(),
      loadBuffer: vi.fn(),
      prepareAudio: vi.fn(),
    } as unknown as ProjectOpsDeps['player'],
    history,
    selection: { clear: vi.fn() } as unknown as ProjectOpsDeps['selection'],
    viewport: { loadTimelineZoom: vi.fn(), visibleDuration: 1000 } as unknown as ProjectOpsDeps['viewport'],
    cloudApi: { listSaves: vi.fn(), deleteSave: vi.fn() } as unknown as ProjectOpsDeps['cloudApi'],
    getUser: () => null,
    projectIdRef,
    createdAtRef,
    sampleMapRef,
    embeddedNamesRef,
    extraFilesRef,
    difficultySetRef,
    setDifficultySet: vi.fn(),
    setDirty,
    setDivisor: vi.fn(),
    setZoom: vi.fn(),
    setTime: vi.fn(),
    setTrackName: vi.fn(),
    trackName: null,
    setLastSavedAt: vi.fn(),
    setCurrentProjectId,
    setNotice: vi.fn(),
    setCloudBusy: vi.fn(),
    setCloudSaves: vi.fn(),
    setCloudError: vi.fn(),
    clearEmbeddedSamples: vi.fn(),
    addEmbeddedSample: vi.fn(),
    setBackgroundBlob: vi.fn(),
    clearTimingMarks: vi.fn(),
    ...overrides,
  };

  const captured: { current?: ReturnType<typeof useProjectOps> } = {};
  function Harness() {
    const value = useProjectOps(deps);
    useEffect(() => {
      captured.current = value;
    });
    return null;
  }
  const host = document.createElement('div');
  const root = createRoot(host);
  flushSync(() => root.render(createElement(Harness)));
  return { ops: captured.current!, history, beatmap, projectIdRef, setDirty, unmount: () => root.unmount() };
}

describe('useProjectOps local history operations (desktop)', () => {
  it('listLocalProjects classifies unsaved / saved / cloud and sorts newest first', async () => {
    const backend = createMemoryBackend();
    const projectStore = new EditorProjectStore(backend);
    const assetStore = new ProjectAssetStore(backend);

    const unsaved = makeProject('p-unsaved', 'Unsaved Map', 3000);
    const saved = makeProject('p-saved', 'Saved Map', 2000);
    const cleanSwitch = { ...makeProject('p-clean-switch', 'Clean Switch Map', 1500), unsavedChanges: false };
    const cloud = makeProject('p-cloud', 'Cloud Map', 1000, 1000);
    await projectStore.save(unsaved);
    await projectStore.save(saved);
    await projectStore.save(cleanSwitch);
    await backend.saveSnapshotWithAssets(saved, {
      audio: null,
      background: null,
      backgroundFiles: [],
      embeddedSamples: [],
      difficulties: [],
      extraFiles: [],
    });
    await backend.saveSnapshotWithAssets(
      { ...cleanSwitch, updatedAt: 1200 },
      {
        audio: null,
        background: null,
        backgroundFiles: [],
        embeddedSamples: [],
        difficulties: [],
        extraFiles: [],
      },
    );
    await projectStore.save(cloud);

    const mounted = mountOps({ projectStore, assetStore });
    try {
      const list = await mounted.ops.listLocalProjects();
      expect(list).toEqual([
        { id: 'p-unsaved', name: 'Unsaved Map', updatedAt: 3000, status: 'unsaved' },
        { id: 'p-saved', name: 'Saved Map', updatedAt: 2000, status: 'saved' },
        { id: 'p-clean-switch', name: 'Clean Switch Map', updatedAt: 1500, status: 'saved' },
        { id: 'p-cloud', name: 'Cloud Map', updatedAt: 1000, status: 'cloud' },
      ]);
    } finally {
      mounted.unmount();
    }
  });

  it('doOpenLocalProject confirms when dirty, caches current edits before switching, and touches target', async () => {
    const backend = createMemoryBackend();
    const projectStore = new EditorProjectStore(backend);
    const assetStore = new ProjectAssetStore(backend);
    const cur = makeProject('p-current', 'Current Map', 1000);
    cur.beatmap.timingPoints.push({
      time: 0, beatLength: 500, meter: 4, sampleSet: 'normal', sampleIndex: 0, volume: 80, uninherited: true, effects: 0,
    });
    const target = makeProject('p-other', 'Other Map', 2000);
    await projectStore.save(cur);
    await projectStore.save(target);

    const mounted = mountOps({ projectStore, assetStore });
    mounted.beatmap.replaceData(cur.beatmap);
    mounted.history.markUnsaved();
    try {
      confirmDialogMock.mockResolvedValueOnce(false);
      expect(await mounted.ops.doOpenLocalProject('p-other')).toBe(false);
      expect(mounted.projectIdRef.current).toBe('p-current');

      confirmDialogMock.mockResolvedValueOnce(true);
      expect(await mounted.ops.doOpenLocalProject('p-other')).toBe(true);
      expect(mounted.projectIdRef.current).toBe('p-other');
      expect(await projectStore.lastOpenedId()).toBe('p-other');
      expect(await projectStore.load('p-current')).not.toBeNull();
    } finally {
      mounted.unmount();
    }
  });

  it('doDeleteLocalProject blocks active project and deletes non-active project with assets', async () => {
    const backend = createMemoryBackend();
    const projectStore = new EditorProjectStore(backend);
    const assetStore = new ProjectAssetStore(backend);
    await projectStore.save(makeProject('p-current', 'Current Map', 1000));
    await projectStore.save(makeProject('p-old', 'Old Map', 2000));
    await assetStore.saveBackground('p-old', 'bg.jpg', new Blob(['x']));

    const mounted = mountOps({ projectStore, assetStore });
    try {
      expect(await mounted.ops.doDeleteLocalProject('p-current')).toBe(false);
      expect(await projectStore.load('p-current')).not.toBeNull();

      expect(await mounted.ops.doDeleteLocalProject('p-old')).toBe(true);
      expect(await projectStore.load('p-old')).toBeNull();
      expect(await assetStore.loadBackground('p-old')).toBeNull();
    } finally {
      mounted.unmount();
    }
  });

  it('doDeleteLocalProject and doOpenLocalProject are mutually exclusive while queued', async () => {
    const backend = createMemoryBackend();
    const projectStore = new EditorProjectStore(backend);
    const assetStore = new ProjectAssetStore(backend);
    await projectStore.save(makeProject('p-current', 'Current Map', 1000));
    await projectStore.save(makeProject('p-target', 'Target Map', 2000));

    let releaseDelete!: () => void;
    const origDelete = backend.deleteProject.bind(backend);
    const deleteGate = new Promise<void>((resolve) => { releaseDelete = resolve; });
    let deleteStarted!: () => void;
    const deleteStartedPromise = new Promise<void>((resolve) => { deleteStarted = resolve; });
    backend.deleteProject = async (id) => {
      deleteStarted();
      await deleteGate;
      return origDelete(id);
    };

    const mounted = mountOps({ projectStore, assetStore });
    try {
      const delPromise = mounted.ops.doDeleteLocalProject('p-target');
      await deleteStartedPromise;
      expect(await mounted.ops.doOpenLocalProject('p-target')).toBe(false);
      expect(mounted.projectIdRef.current).toBe('p-current');
      releaseDelete();
      expect(await delPromise).toBe(true);
    } finally {
      mounted.unmount();
    }
  });

  it('doClearOtherLocalProjects reports unsaved count, cancels cleanly, skips current project, and clears others', async () => {
    const backend = createMemoryBackend();
    const projectStore = new EditorProjectStore(backend);
    const assetStore = new ProjectAssetStore(backend);
    const cur = makeProject('p-current', 'Current Map', 3000);
    const unsaved = makeProject('p-unsaved', 'Unsaved Map', 2000);
    const saved = makeProject('p-saved', 'Saved Map', 1000);
    await projectStore.save(cur);
    await projectStore.save(unsaved);
    await projectStore.save(saved);
    await backend.saveSnapshotWithAssets(saved, {
      audio: null,
      background: null,
      backgroundFiles: [],
      embeddedSamples: [],
      difficulties: [],
      extraFiles: [],
    });
    await assetStore.saveBackground('p-unsaved', 'bg.jpg', new Blob(['x']));
    await assetStore.saveBackground('p-current', 'cur.jpg', new Blob(['y']));

    const mounted = mountOps({ projectStore, assetStore });
    try {
      confirmDialogMock.mockResolvedValueOnce(false);
      expect(await mounted.ops.doClearOtherLocalProjects()).toBe(0);
      expect(confirmDialogMock).toHaveBeenCalledWith(expect.objectContaining({
        tone: 'danger',
        title: '清空其它缓存图谱',
        description: expect.stringContaining('1 个包含未保存的修改'),
      }));
      expect(await projectStore.load('p-unsaved')).not.toBeNull();

      confirmDialogMock.mockResolvedValueOnce(true);
      expect(await mounted.ops.doClearOtherLocalProjects()).toBe(2);
      expect(await projectStore.load('p-current')).not.toBeNull();
      expect(await assetStore.loadBackground('p-current')).not.toBeNull();
      expect(await projectStore.load('p-unsaved')).toBeNull();
      expect(await projectStore.load('p-saved')).toBeNull();
      expect(await assetStore.loadBackground('p-unsaved')).toBeNull();
    } finally {
      mounted.unmount();
    }
  });

  it('doClearOtherLocalProjects skips target that becomes active during confirmation', async () => {
    const backend = createMemoryBackend();
    const projectStore = new EditorProjectStore(backend);
    const assetStore = new ProjectAssetStore(backend);
    await projectStore.save(makeProject('p-current', 'Current Map', 3000));
    await projectStore.save(makeProject('p-switch', 'Switched Map', 2000));
    await projectStore.save(makeProject('p-old', 'Old Map', 1000));

    const mounted = mountOps({ projectStore, assetStore });
    try {
      confirmDialogMock.mockImplementationOnce(async () => {
        mounted.projectIdRef.current = 'p-switch';
        return true;
      });
      expect(await mounted.ops.doClearOtherLocalProjects()).toBe(1);
      expect(await projectStore.load('p-switch')).not.toBeNull();
      expect(await projectStore.load('p-current')).not.toBeNull();
      expect(await projectStore.load('p-old')).toBeNull();
    } finally {
      mounted.unmount();
    }
  });

  it('doClearOtherLocalProjects skips target updated during confirmation and handles list failure cleanly', async () => {
    const backend = createMemoryBackend();
    const projectStore = new EditorProjectStore(backend);
    const assetStore = new ProjectAssetStore(backend);
    await projectStore.save(makeProject('p-current', 'Current Map', 3000));
    await projectStore.save(makeProject('p-updated', 'Updated Map', 2000));
    await projectStore.save(makeProject('p-old', 'Old Map', 1000));

    const mounted = mountOps({ projectStore, assetStore });
    try {
      confirmDialogMock.mockImplementationOnce(async () => {
        await projectStore.save({ ...makeProject('p-updated', 'Updated Draft', 9000), unsavedChanges: true });
        return true;
      });
      expect(await mounted.ops.doClearOtherLocalProjects()).toBe(1);
      expect(await projectStore.load('p-updated')).not.toBeNull();
      expect(await projectStore.load('p-old')).toBeNull();

      const origSummaries = projectStore.cacheSummaries.bind(projectStore);
      projectStore.cacheSummaries = async () => { throw new Error('idb read failed'); };
      expect(await mounted.ops.doClearOtherLocalProjects()).toBe(0);
      projectStore.cacheSummaries = origSummaries;
    } finally {
      mounted.unmount();
    }
  });
});

describe('LocalHistory component (desktop)', () => {
  it('renders 缓存图谱 label, filters search, confirms delete, and triggers clear-others', async () => {
    const onOpen = vi.fn();
    const onDelete = vi.fn();
    const onRefresh = vi.fn(async () => {});
    const onClearOthers = vi.fn(async () => {});
    const props: LocalHistoryProps = {
      label: '缓存图谱',
      projects: [
        { id: 'p-cur', name: 'Alpha Map', updatedAt: 2000, status: 'unsaved' },
        { id: 'p-old', name: 'Beta Map', updatedAt: 1000, status: 'saved' },
      ],
      currentProjectId: 'p-cur',
      busy: false,
      error: null,
      loadThumb: async () => null,
      onRefresh,
      onOpen,
      onDelete,
      onClearOthers,
    };

    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    try {
      flushSync(() => root.render(createElement(LocalHistory, props)));
      const trigger = host.querySelector<HTMLButtonElement>('[data-testid="local-history-trigger"]')!;
      expect(trigger.textContent).toContain('缓存图谱');
      expect(trigger.textContent).toContain('2');

      flushSync(() => trigger.click());
      const flyout = document.body.querySelector<HTMLElement>('[data-testid="local-history-flyout"]')!;
      expect(flyout).not.toBeNull();
      expect(flyout.textContent).toContain('共 2 个缓存图谱');
      expect(onRefresh).toHaveBeenCalledOnce();

      const delButtons = flyout.querySelectorAll<HTMLButtonElement>('[data-testid="local-history-delete"]');
      expect(delButtons[0].disabled).toBe(true);
      expect(delButtons[1].disabled).toBe(false);
      flushSync(() => delButtons[1].click());
      expect(onDelete).not.toHaveBeenCalled();
      expect(delButtons[1].textContent).toContain('确认删除?');
      flushSync(() => delButtons[1].click());
      expect(onDelete).toHaveBeenCalledWith('p-old');

      const clearBtn = flyout.querySelector<HTMLButtonElement>('[data-testid="local-history-clear-others"]')!;
      expect(clearBtn.disabled).toBe(false);
      flushSync(() => clearBtn.click());
      await new Promise((r) => setTimeout(r, 0));
      expect(onClearOthers).toHaveBeenCalledOnce();
    } finally {
      root.unmount();
      host.remove();
    }
  });

  it('keeps flyout open on first click immediately after mouse hover', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    try {
      flushSync(() => root.render(createElement(LocalHistory, {
        label: '缓存图谱',
        projects: [{ id: 'p-cur', name: 'Current', updatedAt: 2000, status: 'saved' }],
        currentProjectId: 'p-cur',
        busy: false,
        error: null,
        loadThumb: async () => null,
        onRefresh: async () => {},
        onOpen: vi.fn(),
        onDelete: vi.fn(),
      })));
      const trigger = host.querySelector<HTMLButtonElement>('[data-testid="local-history-trigger"]')!;
      const propsKey = Object.keys(trigger).find((k) => k.startsWith('__reactProps$'))!;
      const reactProps = (trigger as unknown as Record<string, { onPointerEnter?: (e: { pointerType: string }) => void }>)[propsKey];
      flushSync(() => reactProps.onPointerEnter?.({ pointerType: 'mouse' }));
      expect(trigger.getAttribute('aria-expanded')).toBe('true');

      flushSync(() => trigger.click());
      expect(trigger.getAttribute('aria-expanded')).toBe('true');

      flushSync(() => trigger.click());
      expect(trigger.getAttribute('aria-expanded')).toBe('false');
    } finally {
      root.unmount();
      host.remove();
    }
  });
});

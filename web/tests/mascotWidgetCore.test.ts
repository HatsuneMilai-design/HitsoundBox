// @vitest-environment jsdom
import { act, createElement as h } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MascotWidgetCore } from '@/components/mascot/MascotWidgetCore';
import { MASCOT_ASSETS } from '@/components/mascot/mascotAssets';
import { DEFAULT_MASCOT_SETTINGS, saveMascotSettings, setMascotEnabled } from '@/components/mascot/mascotSettings';
import type { MascotEditorBridgeAdapter, MascotEditorBridgeState } from '@/components/mascot/mascotTypes';

const { toastMock } = vi.hoisted(() => ({
  toastMock: {
    success: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
  },
}));

vi.mock('sonner', () => ({ toast: toastMock }));

function makeBridge(overrides: Partial<MascotEditorBridgeAdapter> = {}) {
  const stateListeners = new Set<(s: MascotEditorBridgeState) => void>();
  const bridge: MascotEditorBridgeAdapter = {
    readLiveState: () => ({
      active: true,
      beatmapKey: 'bm-1',
      difficultyId: 'diff-1',
      difficultyVersion: 'Insane',
      issues: [],
    }),
    subscribeState: (cb) => {
      stateListeners.add(cb);
      return () => {
        stateListeners.delete(cb);
      };
    },
    subscribeSoundEvent: () => () => {},
    jumpToIssue: vi.fn(() => true),
    openHelp: vi.fn(() => true),
    openMapsetTools: vi.fn(() => true),
    ...overrides,
  };
  return {
    bridge,
    emitState: (s: MascotEditorBridgeState) => {
      stateListeners.forEach((cb) => cb(s));
    },
  };
}

let root: Root;
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  window.localStorage.clear();
  window.sessionStorage.clear();
  saveMascotSettings({ ...DEFAULT_MASCOT_SETTINGS, enabled: true });
  Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: 1280 });
  Object.defineProperty(window, 'innerHeight', { configurable: true, writable: true, value: 800 });
  root = createRoot(document.body.appendChild(document.createElement('div')));
});

afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  vi.clearAllMocks();
});

describe('MascotWidgetCore 轻量品牌吉祥物交互', () => {
  it('快捷菜单可直接打开图集工具与自检，且不含聊天抽屉或输入框', async () => {
    const { bridge } = makeBridge();
    await act(async () => {
      root.render(
        h(MascotWidgetCore, {
          platform: 'web',
          view: 'editor',
          userId: 42,
          username: 'Alice',
          previousSeenAt: null,
          meChecked: true,
          assets: MASCOT_ASSETS,
          editorBridge: bridge,
          onNavigateLink: vi.fn(),
          onOpenPageHelp: vi.fn(),
          isEditorPlaying: false,
        }),
      );
    });

    expect(document.querySelector('[data-testid="mascot-stage"]')).not.toBeNull();
    expect(document.querySelector('textarea')).toBeNull();

    const menuBtn = document.querySelector('[data-testid="mascot-quick-menu"]') as HTMLButtonElement;
    await act(async () => {
      menuBtn.click();
    });
    const menu = document.querySelector('[data-testid="mascot-menu"]');
    expect(menu).not.toBeNull();

    const toolsBtn = Array.from(menu!.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('图集工具与自检'),
    );
    expect(toolsBtn).toBeDefined();
    await act(async () => {
      toolsBtn!.click();
    });
    expect(bridge.openMapsetTools).toHaveBeenCalledTimes(1);
  });

  it('播放中处于免打扰模式时，谱面问题收纳为角标并在点击后展示跳转与图集工具按钮', async () => {
    const { bridge, emitState } = makeBridge();
    await act(async () => {
      root.render(
        h(MascotWidgetCore, {
          platform: 'web',
          view: 'editor',
          userId: 42,
          username: 'Alice',
          previousSeenAt: null,
          meChecked: true,
          assets: MASCOT_ASSETS,
          editorBridge: bridge,
          onNavigateLink: vi.fn(),
          onOpenPageHelp: vi.fn(),
          isEditorPlaying: true,
        }),
      );
    });

    await act(async () => {
      emitState({
        active: true,
        beatmapKey: 'bm-1',
        difficultyId: 'diff-1',
        difficultyVersion: 'Insane',
        issues: [
          {
            kind: 'overlapping-green-lines',
            signature: 'gl:2:1000',
            count: 2,
            firstTimeMs: 1000,
            summary: '有 2 处绿线重叠',
          },
        ],
      });
    });

    expect(document.querySelector('[data-testid="mascot-bubble"]')).toBeNull();
    const badge = document.querySelector('[data-testid="mascot-quiet-badge"]') as HTMLButtonElement;
    expect(badge).not.toBeNull();
    expect(badge.textContent).toBe('1');

    await act(async () => {
      badge.click();
    });
    const bubble = document.querySelector('[data-testid="mascot-bubble"]');
    expect(bubble?.textContent).toContain('图集工具与自检');
    const jumpBtn = Array.from(bubble!.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('00:01:000'),
    );
    await act(async () => {
      jumpBtn!.click();
    });
    expect(bridge.jumpToIssue).toHaveBeenCalledWith(1000, undefined);
  });

  it('可收起为迷你胶囊并可从设置彻底隐藏', async () => {
    const { bridge } = makeBridge();
    await act(async () => {
      root.render(
        h(MascotWidgetCore, {
          platform: 'web',
          view: 'library',
          userId: null,
          username: null,
          previousSeenAt: null,
          meChecked: true,
          assets: MASCOT_ASSETS,
          editorBridge: bridge,
          onNavigateLink: vi.fn(),
          onOpenPageHelp: vi.fn(),
          isEditorPlaying: false,
        }),
      );
    });

    const collapseBtn = document.querySelector('[data-testid="mascot-quick-collapse"]') as HTMLButtonElement;
    await act(async () => {
      collapseBtn.click();
    });
    const pill = document.querySelector('[data-testid="mascot-collapsed-pill"]') as HTMLButtonElement;
    expect(pill).not.toBeNull();

    await act(async () => {
      pill.click();
    });
    expect(document.querySelector('[data-testid="mascot-stage"]')).not.toBeNull();

    const menuBtn = document.querySelector('[data-testid="mascot-quick-menu"]') as HTMLButtonElement;
    await act(async () => {
      menuBtn.click();
    });
    const hideBtn = Array.from(document.querySelectorAll('[data-testid="mascot-menu"] button')).find((b) =>
      b.textContent?.includes('隐藏十云'),
    ) as HTMLButtonElement | undefined;
    await act(async () => {
      hideBtn!.click();
    });
    expect(document.querySelector('[data-testid="mascot-stage"]')).toBeNull();
    expect(document.querySelector('[data-testid="mascot-collapsed-pill"]')).toBeNull();
    expect(toastMock.info).toHaveBeenCalled();

    await act(async () => {
      setMascotEnabled(true);
    });
    expect(document.querySelector('[data-testid="mascot-stage"]')).not.toBeNull();
  });

  it('切换难度后旧问题气泡立即失效且不会污染新难度角标确认状态', async () => {
    const { bridge, emitState } = makeBridge();
    await act(async () => {
      root.render(
        h(MascotWidgetCore, {
          platform: 'web',
          view: 'editor',
          userId: 42,
          username: 'Alice',
          previousSeenAt: null,
          meChecked: true,
          assets: MASCOT_ASSETS,
          editorBridge: bridge,
          onNavigateLink: vi.fn(),
          onOpenPageHelp: vi.fn(),
          isEditorPlaying: true,
        }),
      );
    });

    const sharedIssue = {
      kind: 'overlapping-green-lines' as const,
      signature: 'gl:1:12000',
      count: 1,
      firstTimeMs: 12000,
      summary: '有 1 处绿线重叠',
    };

    await act(async () => {
      emitState({
        active: true,
        beatmapKey: 'diff-a',
        difficultyId: 'a',
        difficultyVersion: 'Hard',
        issues: [sharedIssue],
      });
    });

    const badgeA = document.querySelector('[data-testid="mascot-quiet-badge"]') as HTMLButtonElement;
    expect(badgeA).not.toBeNull();
    await act(async () => {
      badgeA.click();
    });
    expect(document.querySelector('[data-testid="mascot-bubble"]')).not.toBeNull();
    expect(document.querySelector('[data-testid="mascot-quiet-badge"]')).toBeNull();

    await act(async () => {
      emitState({
        active: true,
        beatmapKey: 'diff-b',
        difficultyId: 'b',
        difficultyVersion: 'Insane',
        issues: [sharedIssue],
      });
    });

    expect(document.querySelector('[data-testid="mascot-bubble"]')).toBeNull();
    const badgeB = document.querySelector('[data-testid="mascot-quiet-badge"]') as HTMLButtonElement;
    expect(badgeB).not.toBeNull();
    expect(badgeB.textContent).toBe('1');
  });

  it('默认配置下看板娘处于关闭状态，不渲染悬浮舞台', async () => {
    saveMascotSettings(DEFAULT_MASCOT_SETTINGS);
    const { bridge } = makeBridge();
    await act(async () => {
      root.render(
        h(MascotWidgetCore, {
          platform: 'web',
          view: 'library',
          userId: 42,
          username: 'Alice',
          previousSeenAt: null,
          meChecked: true,
          assets: MASCOT_ASSETS,
          editorBridge: bridge,
          onNavigateLink: vi.fn(),
          onOpenPageHelp: vi.fn(),
          isEditorPlaying: false,
        }),
      );
    });
    expect(document.querySelector('.hsb-mascot-stage')).toBeNull();
  });
});

it('observes modals only while enabled and merges queued checks', async () => {
  setMascotEnabled(false);
  const observe = vi.fn();
  const disconnect = vi.fn();
  let notify = () => {};
  vi.stubGlobal('MutationObserver', class {
    constructor(cb: () => void) { notify = cb; }
    observe = observe;
    disconnect = disconnect;
  });
  const query = vi.spyOn(document, 'querySelector');
  try {
    await act(async () => root.render(h(MascotWidgetCore, {
      platform: 'web', view: 'editor', userId: 42, username: 'Alice', previousSeenAt: null,
      meChecked: true, assets: MASCOT_ASSETS, editorBridge: makeBridge().bridge,
      onNavigateLink: vi.fn(), onOpenPageHelp: vi.fn(), isEditorPlaying: false,
    })));
    expect(observe).not.toHaveBeenCalled();
    await act(async () => setMascotEnabled(true));
    expect(observe).toHaveBeenCalledOnce();
    query.mockClear();
    await act(async () => { notify(); notify(); });
    expect(query).toHaveBeenCalledOnce();
    await act(async () => setMascotEnabled(false));
    expect(disconnect).toHaveBeenCalledOnce();
  } finally {
    query.mockRestore();
    vi.stubGlobal('MutationObserver', window.MutationObserver);
  }
});

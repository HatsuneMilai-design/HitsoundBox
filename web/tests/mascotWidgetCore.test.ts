// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { act, createElement as h } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MascotEditProposal } from '@/editor/beatmap/mascotEditTypes';
import { MascotWidgetCore, type MascotWidgetCoreProps } from '@/components/mascot/MascotWidgetCore';
import { saveScopedMascotHistory } from '@/components/mascot/mascotInteraction';
import { MASCOT_ASSETS } from '@/components/mascot/mascotAssets';
import type { MascotEditorBridgeAdapter, MascotEditorStateSnapshot } from '@/components/mascot/mascotTypes';
import { clearEditorMascotGeometryPreview, registerEditorMascotControls } from '@/lib/mascotEditorBridge';

const { toastMock } = vi.hoisted(() => ({
  toastMock: {
    success: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
  },
}));

vi.mock('sonner', () => ({ toast: toastMock }));

class FakeAudio {
  static instances: FakeAudio[] = [];
  src: string;
  volume = 1;
  paused = true;
  onended: (() => void) | null = null;
  onerror: (() => void) | null = null;
  play = vi.fn(async () => {
    this.paused = false;
  });
  pause = vi.fn(() => {
    this.paused = true;
  });
  constructor(src: string) {
    this.src = src;
    FakeAudio.instances.push(this);
  }
}

function makeProposal(id = 'p1'): MascotEditProposal {
  return {
    id,
    title: '自动清理重叠绿线',
    summary: ['移除 1 条重叠绿线'],
    operations: [{ op: 'fix_issues', issueKinds: ['overlapping_green_lines'] }],
  };
}

function makeBridge(overrides: Partial<MascotEditorBridgeAdapter> = {}) {
  const stateListeners = new Set<(s: MascotEditorStateSnapshot) => void>();
  const bridge: MascotEditorBridgeAdapter = {
    readContextKey: () => 'ctx-1',
    readProjectSaveKey: () => 'proj-1',
    inspectCurrentSnap: () => null,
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
    jumpToIssue: vi.fn(),
    openHelp: vi.fn(() => true),
    openAddSample: vi.fn(() => true),
    openMapsetTools: vi.fn(() => true),
    readMapsetSnapshot: vi.fn(async () => null),
    previewEdit: vi.fn(async () => ({
      canApply: true,
      requiresObjectEditing: false,
      affectedDifficulties: [{ id: 'diff-1', version: 'Insane', isCurrent: true, isRaw: false, changes: ['移除 1 条重叠绿线'] }],
      affectedObjectCount: 1,
      warnings: [],
      focusTimeMs: null,
    })),
    applyEdit: vi.fn(async () => ({
      ok: true as const,
      summary: '已移除 1 条重叠绿线',
      affectedDiffCount: 1,
      rollbackToken: { id: 'rb-1', label: '清理重叠绿线', createdAt: Date.now() },
      focusTimeMs: null,
    })),
    rollbackEdit: vi.fn(async () => ({ ok: true, message: '已撤销' })),
    clearGeometryPreview: vi.fn(),
    switchToObjectsMode: vi.fn(() => true),
    triggerSave: vi.fn(async () => true),
    ...overrides,
  };
  return {
    bridge,
    emitState: (s: MascotEditorStateSnapshot) => {
      stateListeners.forEach((cb) => cb(s));
    },
  };
}

let root: Root;
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('Audio', FakeAudio);
  FakeAudio.instances = [];
  window.localStorage.clear();
  window.sessionStorage.clear();
  window.sessionStorage.setItem('hsb.mascot.greeted.v1:u:42', '1');
  Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: 1280 });
  Object.defineProperty(window, 'innerHeight', { configurable: true, writable: true, value: 800 });
  root = createRoot(document.body.appendChild(document.createElement('div')));
});

afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function baseProps(overrides: Partial<MascotWidgetCoreProps> = {}): MascotWidgetCoreProps {
  const { bridge } = makeBridge();
  return {
    platform: 'web',
    view: 'editor',
    userId: 42,
    username: 'Tester',
    previousSeenAt: null,
    meChecked: true,
    masterVolume: 0.8,
    assets: MASCOT_ASSETS,
    editorBridge: bridge,
    chatApi: vi.fn(async () => ({ reply: '收到', mood: 'normal' as const })),
    onNavigateLink: vi.fn(),
    onOpenPageHelp: vi.fn(),
    claimAudition: vi.fn(),
    releaseAudition: vi.fn(),
    isEditorPlaying: false,
    isShortcutBlocked: () => false,
    ...overrides,
  };
}

async function openDrawerAndSend(text: string) {
  if (!document.querySelector('.hsb-mascot-drawer')) {
    const quickChat = document.querySelector<HTMLButtonElement>('.hsb-mascot-quick-chat');
    expect(quickChat).toBeTruthy();
    await act(async () => {
      quickChat!.click();
    });
  }
  const textarea = document.querySelector<HTMLTextAreaElement>('.hsb-mascot-drawer-textarea');
  expect(textarea).toBeTruthy();
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(textarea!, text);
    textarea!.dispatchEvent(new Event('input', { bubbles: true }));
  });
  const form = document.querySelector<HTMLFormElement>('.hsb-mascot-drawer-foot');
  await act(async () => {
    form!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  });
}

describe('MascotWidgetCore A12 / A15 / A26 回归测试', () => {
  it('A12: 改图提案后穿插普通对话再发「好的」不得误自动应用旧提案；仅紧邻提案且在编辑器中允许口语确认', async () => {
    const proposal = makeProposal('p-old');
    const { bridge } = makeBridge();
    const chatApi = vi
      .fn<MascotWidgetCoreProps['chatApi']>()
      .mockResolvedValueOnce({ reply: '给你准备了修改方案', mood: 'normal', editProposal: proposal })
      .mockResolvedValueOnce({ reply: '今天天气不错', mood: 'happy' })
      .mockResolvedValueOnce({ reply: '嗯嗯好的', mood: 'normal' });

    const props = baseProps({ editorBridge: bridge, chatApi, view: 'editor' });
    await act(async () => {
      root.render(h(MascotWidgetCore, props));
    });

    await openDrawerAndSend('帮我清理重叠绿线');
    expect(bridge.previewEdit).toHaveBeenCalledTimes(1);

    // 插入一轮普通问答打断
    await openDrawerAndSend('顺便聊个别的');
    expect(chatApi).toHaveBeenCalledTimes(2);

    // 此时回复「好的」不应回溯自动应用旧提案
    await openDrawerAndSend('好的');
    expect(bridge.applyEdit).not.toHaveBeenCalled();
    expect(chatApi).toHaveBeenCalledTimes(3);
  });

  it('A12: 编辑器内紧邻 pending 提案直接回复「好的」正常触发 applyEdit', async () => {
    const proposal = makeProposal('p-direct');
    const { bridge } = makeBridge();
    const chatApi = vi
      .fn<MascotWidgetCoreProps['chatApi']>()
      .mockResolvedValueOnce({ reply: '准备好了，确认吗？', mood: 'normal', editProposal: proposal });

    const props = baseProps({ editorBridge: bridge, chatApi, view: 'editor' });
    await act(async () => {
      root.render(h(MascotWidgetCore, props));
    });
    await openDrawerAndSend('帮我清理重叠绿线');
    await openDrawerAndSend('好的');
    expect(bridge.applyEdit).toHaveBeenCalledTimes(1);
    expect(bridge.applyEdit).toHaveBeenCalledWith(proposal);
    expect(chatApi).toHaveBeenCalledTimes(1);
  });

  it('A12: 离开编辑器视图后，即使最后一条消息是 pending 提案，回复「好的」也不触发 applyEdit', async () => {
    const proposal = makeProposal('p-view');
    const { bridge } = makeBridge();
    const chatApi = vi
      .fn<MascotWidgetCoreProps['chatApi']>()
      .mockResolvedValueOnce({ reply: '方案好了', mood: 'normal', editProposal: proposal })
      .mockResolvedValueOnce({ reply: '收到', mood: 'normal' });

    const props = baseProps({ editorBridge: bridge, chatApi, view: 'editor' });
    await act(async () => {
      root.render(h(MascotWidgetCore, props));
    });
    await openDrawerAndSend('帮我修一下');
    expect(bridge.previewEdit).toHaveBeenCalledTimes(1);

    // 切离编辑器视图
    await act(async () => {
      root.render(h(MascotWidgetCore, { ...props, view: 'library' }));
    });
    await openDrawerAndSend('好的');
    expect(bridge.applyEdit).not.toHaveBeenCalled();
    expect(chatApi).toHaveBeenCalledTimes(2);
  });

  it('A15(1): 父组件重渲染传入新内联 releaseAudition 引用时不会掐断正在播放的试听', async () => {
    const { bridge } = makeBridge();
    const chatApi = vi.fn<MascotWidgetCoreProps['chatApi']>().mockResolvedValueOnce({
      reply: '给你找到一个音效',
      mood: 'normal',
      sounds: [
        {
          entryKey: 'lib/kick.wav',
          filename: 'kick.wav',
          libraryName: 'Drum Pack',
          format: 'wav',
          streamUrl: '/api/stream/kick.wav',
          url: '/library/1',
        },
      ],
    });
    const releaseA = vi.fn();
    const releaseB = vi.fn();
    const props = baseProps({ editorBridge: bridge, chatApi, releaseAudition: releaseA });
    await act(async () => {
      root.render(h(MascotWidgetCore, props));
    });
    await openDrawerAndSend('找个底鼓');

    const playBtn = document.querySelector<HTMLButtonElement>('.hsb-mascot-sound-play');
    expect(playBtn).toBeTruthy();
    await act(async () => {
      playBtn!.click();
    });
    expect(FakeAudio.instances).toHaveLength(1);
    expect(FakeAudio.instances[0].paused).toBe(false);

    // 父组件重渲染并传入新的内联回调引用
    await act(async () => {
      root.render(h(MascotWidgetCore, { ...props, releaseAudition: releaseB, masterVolume: 0.7 }));
    });
    expect(FakeAudio.instances[0].pause).not.toHaveBeenCalled();
    expect(releaseA).not.toHaveBeenCalled();
    expect(releaseB).not.toHaveBeenCalled();
  });

  it('A15(2): 视口跨阈值缩小至窄屏时走完整 collapseMascot 清理音频、抽屉与几何预览', async () => {
    const { bridge } = makeBridge();
    const chatApi = vi.fn<MascotWidgetCoreProps['chatApi']>().mockResolvedValueOnce({
      reply: '听听这个',
      mood: 'normal',
      sounds: [
        {
          entryKey: 'lib/snare.wav',
          filename: 'snare.wav',
          libraryName: 'Drum Pack',
          format: 'wav',
          streamUrl: '/api/stream/snare.wav',
          url: '/library/1',
        },
      ],
    });
    const props = baseProps({ editorBridge: bridge, chatApi });
    await act(async () => {
      root.render(h(MascotWidgetCore, props));
    });
    await openDrawerAndSend('找个军鼓');
    await act(async () => {
      document.querySelector<HTMLButtonElement>('.hsb-mascot-sound-play')!.click();
    });
    expect(document.querySelector('.hsb-mascot-drawer')).toBeTruthy();
    expect(FakeAudio.instances[0].paused).toBe(false);

    // 视口跨 768px 阈值缩小
    await act(async () => {
      Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: 500 });
      window.dispatchEvent(new Event('resize'));
    });

    expect(document.querySelector('.hsb-mascot-collapsed-pill')).toBeTruthy();
    expect(document.querySelector('.hsb-mascot-drawer')).toBeNull();
    expect(FakeAudio.instances[0].pause).toHaveBeenCalled();
    expect(bridge.clearGeometryPreview).toHaveBeenCalled();
  });

  it('A15(3): 组件卸载时中止在途 SSE/chatApi AbortController', async () => {
    let capturedSignal: AbortSignal | undefined;
    const chatApi = vi.fn<MascotWidgetCoreProps['chatApi']>(
      (_body, signal) =>
        new Promise(() => {
          capturedSignal = signal;
        }),
    );
    const props = baseProps({ chatApi });
    await act(async () => {
      root.render(h(MascotWidgetCore, props));
    });
    await openDrawerAndSend('帮我看图');
    expect(capturedSignal).toBeDefined();
    expect(capturedSignal!.aborted).toBe(false);

    await act(async () => {
      root.unmount();
    });
    expect(capturedSignal!.aborted).toBe(true);
  });

  it('A15(4): 冷却期内到达的新问题不会被提前写入 announcedIssuesRef 导致永久跳过', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-25T10:00:00Z'));
    const { bridge, emitState } = makeBridge();
    const props = baseProps({ editorBridge: bridge, view: 'editor' });
    await act(async () => {
      root.render(h(MascotWidgetCore, props));
    });

    const issueA = {
      kind: 'overlapping-green-lines' as const,
      signature: 'overlap:1',
      count: 1,
      firstTimeMs: 1000,
      summary: '有 1 处重叠绿线',
    };
    const issueB = {
      kind: 'offscreen-objects' as const,
      signature: 'offscreen:2',
      count: 2,
      firstTimeMs: 5000,
      summary: '有 2 处超屏物件',
    };

    // 第一个问题正常弹出
    await act(async () => {
      emitState({ active: true, beatmapKey: 'bm-1', difficultyId: 'd1', difficultyVersion: 'Normal', issues: [issueA] });
    });
    const firstBubbleText = document.querySelector('.hsb-mascot-bubble')?.textContent ?? '';
    expect(firstBubbleText.length).toBeGreaterThan(0);

    // 冷却期内（1秒后）到达问题 B：不能弹窗，但也不得标记为已播报
    await act(async () => {
      vi.advanceTimersByTime(1000);
      emitState({ active: true, beatmapKey: 'bm-1', difficultyId: 'd1', difficultyVersion: 'Normal', issues: [issueA, issueB] });
    });
    expect(document.querySelector('.hsb-mascot-bubble')?.textContent).toBe(firstBubbleText);

    // 冷却期结束后（再过 15 秒）再次触发巡检，问题 B 必须能够弹出
    await act(async () => {
      vi.advanceTimersByTime(15_000);
      emitState({ active: true, beatmapKey: 'bm-1', difficultyId: 'd1', difficultyVersion: 'Normal', issues: [issueA, issueB] });
    });
    const secondBubbleText = document.querySelector('.hsb-mascot-bubble')?.textContent ?? '';
    expect(secondBubbleText.length).toBeGreaterThan(0);
    expect(secondBubbleText).not.toBe(firstBubbleText);
  });

  it('A15(5) Codex X02: applyEdit 失败回退 pending 时自动刷新预览授权或失效禁点，避免二次点击必拒', async () => {
    const proposal = makeProposal('p-x02');
    let previewTokenValid = false;
    const { bridge } = makeBridge({
      previewEdit: vi.fn(async () => {
        previewTokenValid = true;
        return {
          canApply: true,
          requiresObjectEditing: false,
          affectedDifficulties: [{ id: 'diff-1', version: 'Insane', isCurrent: true, isRaw: false, changes: ['移除 1 条重叠绿线'] }],
          affectedObjectCount: 1,
          warnings: [],
          focusTimeMs: null,
        };
      }),
      applyEdit: vi.fn(async () => {
        if (!previewTokenValid) {
          return { ok: false as const, error: '谱面或选区已变化，请重新预览。' };
        }
        // 模拟 EditorView 先消费 previewToken 再失败
        previewTokenValid = false;
        return { ok: false as const, error: '临时保存失败' };
      }),
    });
    const chatApi = vi.fn<MascotWidgetCoreProps['chatApi']>().mockResolvedValueOnce({
      reply: '准备好了',
      mood: 'normal',
      editProposal: proposal,
    });

    const props = baseProps({ editorBridge: bridge, chatApi });
    await act(async () => {
      root.render(h(MascotWidgetCore, props));
    });
    await openDrawerAndSend('修重叠绿线');
    expect(bridge.previewEdit).toHaveBeenCalledTimes(1);

    const confirmBtn = () => document.querySelector<HTMLButtonElement>('.hsb-mascot-edit-primary');
    expect(confirmBtn()?.disabled).toBe(false);

    // 第一次点击确认 -> applyEdit 消费授权并返回失败
    await act(async () => {
      confirmBtn()!.click();
    });

    // 应自动重新 previewEdit 重新拿到有效授权（或者若重预览失败则禁用按钮）
    expect(bridge.previewEdit).toHaveBeenCalledTimes(2);
    expect(previewTokenValid).toBe(true);
    expect(confirmBtn()?.disabled).toBe(false);

    // 若重新预览抛错，则清空过期 editPreview 并禁用确认按钮
    vi.mocked(bridge.previewEdit).mockRejectedValueOnce(new Error('谱面已变化'));
    await act(async () => {
      confirmBtn()!.click();
    });
    expect(confirmBtn()?.disabled).toBe(true);
  });

  it('A26(Mascot): 刷新后从 sessionStorage 恢复历史时右键菜单可清空记忆；Esc 让步顶层弹窗；pointercancel 不吞下次点击；使用 SegmentedControl 且性能模式关毛玻璃与汗滴动画', async () => {
    saveScopedMascotHistory(42, [
      { role: 'user', content: '之前问过的问题' },
      { role: 'assistant', content: '之前的回答' },
    ]);
    const props = baseProps();
    await act(async () => {
      root.render(h(MascotWidgetCore, props));
    });

    // 右键菜单在 transcript 为空但 history 非空时仍应显示「清空对话记忆」
    const hit = document.querySelector<HTMLButtonElement>('.hsb-mascot-actor-hit')!;
    await act(async () => {
      hit.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 200, clientY: 200 }));
    });
    const clearBtn = [...document.querySelectorAll<HTMLButtonElement>('.hsb-mascot-menu-item')].find((b) =>
      b.textContent?.includes('清空对话记忆'),
    );
    expect(clearBtn).toBeTruthy();

    // 打开设置面板：检查主动搭话频率使用了统一 UI 库的 SegmentedControl (.hsb-segmented)
    const settingsBtn = [...document.querySelectorAll<HTMLButtonElement>('.hsb-mascot-menu-item')].find((b) =>
      b.textContent?.includes('十云设置'),
    );
    await act(async () => {
      settingsBtn!.click();
    });
    const seg = document.querySelector('.hsb-mascot-settings .hsb-segmented');
    expect(seg).toBeTruthy();
    expect(seg!.querySelectorAll('.hsb-segmented-item')).toHaveLength(3);

    // 顶层弹窗打开时 Esc 不应关闭十云设置面板
    const topModal = document.createElement('div');
    topModal.className = 'hsb-confirm-dialog';
    document.body.appendChild(topModal);
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(document.querySelector('.hsb-mascot-settings')).toBeTruthy();
    topModal.remove();

    // 顶层弹窗关闭后 Esc 正常关闭十云设置面板
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(document.querySelector('.hsb-mascot-settings')).toBeNull();

    // pointercancel 拖拽中断后不应吞掉下一次左键点击
    hit.setPointerCapture = vi.fn();
    hit.hasPointerCapture = vi.fn(() => true);
    hit.releasePointerCapture = vi.fn();
    await act(async () => {
      hit.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerId: 1, clientX: 100, clientY: 100 }));
      hit.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, button: 0, pointerId: 1, clientX: 130, clientY: 130 }));
      hit.dispatchEvent(new PointerEvent('pointercancel', { bubbles: true, button: 0, pointerId: 1, clientX: 130, clientY: 130 }));
    });
    expect(document.querySelector('.hsb-mascot-bubble')).toBeNull();
    await act(async () => {
      hit.click();
    });
    expect(document.querySelector('.hsb-mascot-bubble')).toBeTruthy();

    // CSS 性能模式禁用快捷按钮毛玻璃与汗滴动画
    const css = readFileSync('../packages/shared/src/components/mascot/MascotWidget.css', 'utf8');
    expect(css).toContain("html[data-performance-mode='true'] .hsb-mascot-quick-chat");
    expect(css).toContain("html[data-performance-mode='true'] .hsb-mascot-quick-collapse");
    expect(css).toMatch(/html\[data-performance-mode='true'\][^{]*\.hsb-mascot-sweat-drop\.is-visible[^{]*\{[^}]*animation:\s*none/s);
  });

  it('R-P2-2(a): 连续生成待确认提案 A 与 B 后取消 A，不得清空 B 的预览授权，B 仍可正常确认应用', async () => {
    const proposalA = { ...makeProposal('p-a'), title: '方案 A' };
    const proposalB = { ...makeProposal('p-b'), title: '方案 B' };

    let activePreview: MascotEditProposal | null = null;
    const clearCalls: Array<string | undefined> = [];
    const { bridge } = makeBridge({
      previewEdit: vi.fn(async (proposal: MascotEditProposal) => {
        activePreview = proposal;
        return {
          canApply: true,
          requiresObjectEditing: false,
          affectedDifficulties: [{ id: 'diff-1', version: 'Insane', isCurrent: true, isRaw: false, changes: [proposal.title] }],
          affectedObjectCount: 1,
          warnings: [],
          focusTimeMs: null,
        };
      }),
      applyEdit: vi.fn(async (proposal: MascotEditProposal) => {
        if (activePreview !== proposal) {
          return { ok: false as const, error: '谱面或选区已变化，请重新预览。' };
        }
        activePreview = null;
        return {
          ok: true as const,
          summary: `已应用 ${proposal.title}`,
          affectedDiffCount: 1,
          rollbackToken: { id: `rb-${proposal.id}`, label: proposal.title, createdAt: Date.now() },
          focusTimeMs: null,
        };
      }),
      clearGeometryPreview: vi.fn((proposalId?: string) => {
        clearCalls.push(proposalId);
        if (!proposalId || activePreview?.id === proposalId) {
          activePreview = null;
        }
      }),
    });

    const chatApi = vi
      .fn<MascotWidgetCoreProps['chatApi']>()
      .mockResolvedValueOnce({ reply: '这是方案 A', mood: 'normal', editProposal: proposalA })
      .mockResolvedValueOnce({ reply: '这是方案 B', mood: 'normal', editProposal: proposalB });

    const props = baseProps({ editorBridge: bridge, chatApi });
    await act(async () => {
      root.render(h(MascotWidgetCore, props));
    });

    await openDrawerAndSend('生成方案 A');
    await openDrawerAndSend('再生成方案 B');

    const cards = () => [...document.querySelectorAll<HTMLElement>('.hsb-mascot-edit-card')];
    expect(cards()).toHaveLength(2);

    // 取消 A：传递 proposalId='p-a'，不破坏 B 的预览授权
    const cancelBtnA = [...cards()[0].querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.trim() === '取消')!;
    await act(async () => {
      cancelBtnA.click();
    });

    expect(clearCalls).toEqual(['p-a']);
    expect(activePreview).toBe(proposalB);
    expect(cards()).toHaveLength(1);

    // 确认 B 一次成功
    const confirmBtnB = cards()[0].querySelector<HTMLButtonElement>('.hsb-mascot-edit-primary')!;
    expect(confirmBtnB.disabled).toBe(false);
    await act(async () => {
      confirmBtnB.click();
    });

    expect(bridge.applyEdit).toHaveBeenCalledTimes(1);
    expect(bridge.applyEdit).toHaveBeenCalledWith(proposalB);
    expect(cards()[0].textContent).toContain('已应用');
  });

  it('R-P2-2(b): 生成 A 后再生成 B，A 标记为需重新预览；点击重新预览 A 接管授权并将 B 标记为需重新预览，随后确认 A 一次成功', async () => {
    const proposalA = { ...makeProposal('p-a2'), title: '方案 A2' };
    const proposalB = { ...makeProposal('p-b2'), title: '方案 B2' };

    let activePreview: MascotEditProposal | null = null;
    const { bridge } = makeBridge({
      previewEdit: vi.fn(async (proposal: MascotEditProposal) => {
        activePreview = proposal;
        return {
          canApply: true,
          requiresObjectEditing: false,
          affectedDifficulties: [{ id: 'diff-1', version: 'Insane', isCurrent: true, isRaw: false, changes: [proposal.title] }],
          affectedObjectCount: 1,
          warnings: [],
          focusTimeMs: null,
        };
      }),
      applyEdit: vi.fn(async (proposal: MascotEditProposal) => {
        if (activePreview !== proposal) {
          return { ok: false as const, error: '谱面或选区已变化，请重新预览。' };
        }
        activePreview = null;
        return {
          ok: true as const,
          summary: `已应用 ${proposal.title}`,
          affectedDiffCount: 1,
          rollbackToken: { id: `rb-${proposal.id}`, label: proposal.title, createdAt: Date.now() },
          focusTimeMs: null,
        };
      }),
      clearGeometryPreview: vi.fn((proposalId?: string) => {
        if (!proposalId || activePreview?.id === proposalId) {
          activePreview = null;
        }
      }),
    });

    const chatApi = vi
      .fn<MascotWidgetCoreProps['chatApi']>()
      .mockResolvedValueOnce({ reply: '这是方案 A2', mood: 'normal', editProposal: proposalA })
      .mockResolvedValueOnce({ reply: '这是方案 B2', mood: 'normal', editProposal: proposalB });

    const props = baseProps({ editorBridge: bridge, chatApi });
    await act(async () => {
      root.render(h(MascotWidgetCore, props));
    });

    await openDrawerAndSend('生成方案 A2');
    await openDrawerAndSend('再生成方案 B2');

    const cards = () => [...document.querySelectorAll<HTMLElement>('.hsb-mascot-edit-card')];
    expect(cards()).toHaveLength(2);

    // 此时 A 的确认按钮禁用且提供重新预览按钮；B 可直接确认
    expect(cards()[0].querySelector<HTMLButtonElement>('.hsb-mascot-edit-primary')!.disabled).toBe(true);
    expect(cards()[1].querySelector<HTMLButtonElement>('.hsb-mascot-edit-primary')!.disabled).toBe(false);
    const rePreviewBtnA = cards()[0].querySelector<HTMLButtonElement>('[data-testid="mascot-repreview-edit"]');
    expect(rePreviewBtnA).toBeTruthy();

    // 点击 A 的重新预览 -> A 接管授权，B 变为需重新预览
    await act(async () => {
      rePreviewBtnA!.click();
    });
    expect(activePreview).toBe(proposalA);
    expect(cards()[0].querySelector<HTMLButtonElement>('.hsb-mascot-edit-primary')!.disabled).toBe(false);
    expect(cards()[1].querySelector<HTMLButtonElement>('.hsb-mascot-edit-primary')!.disabled).toBe(true);
    expect(cards()[1].querySelector<HTMLButtonElement>('[data-testid="mascot-repreview-edit"]')).toBeTruthy();

    // 确认 A 一次成功
    await act(async () => {
      cards()[0].querySelector<HTMLButtonElement>('.hsb-mascot-edit-primary')!.click();
    });
    expect(bridge.applyEdit).toHaveBeenCalledTimes(1);
    expect(bridge.applyEdit).toHaveBeenCalledWith(proposalA);
    expect(cards()[0].textContent).toContain('已应用');
  });

  it('R-P2-2(c): mascotEditorBridge.clearEditorMascotGeometryPreview 透传 proposalId 给 EditorView 控制层', () => {
    const received: Array<string | undefined> = [];
    registerEditorMascotControls({
      seekToTime: () => {},
      openHelp: () => {},
      openAddSample: () => {},
      clearGeometryPreview: (proposalId?: string) => {
        received.push(proposalId);
      },
    });
    try {
      clearEditorMascotGeometryPreview('p-a');
      clearEditorMascotGeometryPreview();
      expect(received).toEqual(['p-a', undefined]);
    } finally {
      registerEditorMascotControls(null);
    }
  });
});

import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { MascotSprite } from '@/components/mascot/MascotSprite';
import {
  MASCOT_NAME_ORIGIN_CHANCE,
  MASCOT_NAME_ORIGIN_EASTER_EGG,
  pickBeatmapIssueLine,
  pickRandomMascotLine,
  pickSoundBanter,
  pickVisitGreeting,
  resolveMascotFrame,
} from '@/components/mascot/mascotLines';
import {
  computeDragSwayDeg,
  getMascotQuickActions,
  nextPokeReaction,
  pickDragDropLine,
} from '@/components/mascot/mascotInteraction';
import {
  clampMascotPosition,
  clampMenuPosition,
  computeBubblePlacement,
  computeSettingsPanelPlacement,
  defaultMascotPosition,
} from '@/components/mascot/mascotPosition';
import {
  DEFAULT_MASCOT_SETTINGS,
  loadMascotCollapsed,
  loadMascotSettings,
  resolveEffectiveScale,
  resolveSpriteSize,
  saveMascotSettings,
  setMascotEnabled,
} from '@/components/mascot/mascotSettings';
import {
  publishEditorMascotState,
  readLiveEditorMascotState,
  registerEditorMascotControls,
} from '@/lib/mascotEditorBridge';

describe('桌面客户端轻量品牌吉祥物「十云」', () => {
  it('左键随机台词不会连续重复同一句且支持彩蛋概率', () => {
    const first = pickRandomMascotLine('beatmaps', null, () => 0);
    expect(first.text).toBe(MASCOT_NAME_ORIGIN_EASTER_EGG.text);
    expect(MASCOT_NAME_ORIGIN_CHANCE).toBeGreaterThan(0);

    const normal = pickRandomMascotLine('beatmaps', null, () => 0.5);
    const second = pickRandomMascotLine('beatmaps', normal.text, () => 0.5);
    expect(second.text).not.toBe(normal.text);
  });

  it('访问问候、试听吐槽和谱面问题提醒返回合适情绪与文案', () => {
    const greeting = pickVisitGreeting({
      username: 'Alice',
      previousSeenAt: new Date(Date.now() - 8 * 86_400_000).toISOString(),
      isGuest: false,
      platform: 'desktop',
    });
    expect(greeting?.text).toContain('Alice');
    expect(greeting?.absenceDays).toBeGreaterThanOrEqual(7);

    const banter = pickSoundBanter({ name: 'soft-hitclap.wav', action: 'audition' }, () => 0);
    expect(banter.text.length).toBeGreaterThan(0);

    const issueLine = pickBeatmapIssueLine({
      kind: 'overlapping-green-lines',
      signature: 'gl:2:100,100',
      count: 2,
      firstTimeMs: 100,
      summary: '重叠绿线',
    });
    expect(issueLine.text).toContain('图集工具与自检');
    expect(issueLine.sweat).toBe(true);
  });

  it('桌面端快捷入口不包含 AI 提问，编辑器包含图集工具与自检', () => {
    const edActions = getMascotQuickActions('editor', 'desktop', { hasSongsFolder: true });
    expect(edActions.some((a) => a.kind === 'open-mapset-tools')).toBe(true);
    expect(edActions.some((a) => a.desktopAction === 'open-songs')).toBe(true);
    expect(edActions.some((a) => a.desktopAction === 'open-hitsound')).toBe(true);
    expect(edActions.some((a) => a.desktopAction === 'check-update')).toBe(true);

    const libActions = getMascotQuickActions('library', 'desktop', { hasSongsFolder: false });
    expect(libActions.some((a) => a.kind === 'navigate' && a.href === '/editor')).toBe(true);
    expect(libActions.some((a) => a.label === '设置 Songs 目录')).toBe(true);
  });

  it('拖拽摆动与连戳反馈符合边界约束', () => {
    expect(computeDragSwayDeg(8, 16, 0)).toBe(2.06);
    expect(computeDragSwayDeg(-8, 16, 0)).toBe(-2.06);
    expect(computeDragSwayDeg(0, 16, 10)).toBe(4.5);
    expect(computeDragSwayDeg(100, 1, 20)).toBe(12);
    expect(computeDragSwayDeg(-100, 1, -20)).toBe(-12);
    expect(computeDragSwayDeg(Infinity, NaN, -Infinity)).toBe(0);

    let stamps: number[] = [];
    for (let i = 0; i < 3; i += 1) {
      const next = nextPokeReaction(stamps, 1000 + i * 200, () => 0);
      stamps = next.timestamps;
      if (i === 2) expect(next.tier).toBe('shy');
    }
    expect(pickDragDropLine(() => 0.1)?.text).toBeTruthy();
    expect(pickDragDropLine(() => 0.9)).toBeNull();
  });

  it('定位计算与立绘帧渲染稳定', () => {
    const vp = { width: 1280, height: 800 };
    const size = { width: 198, height: 202 };
    expect(defaultMascotPosition(vp, size)).toEqual({ x: 1066, y: 588 });
    expect(clampMascotPosition({ x: -100, y: 9999 }, vp, size)).toEqual({ x: 8, y: 590 });
    expect(computeBubblePlacement({ x: 10, y: 20 }, size, vp, 276).place).toBe('bottom');
    expect(computeSettingsPanelPlacement({ x: 1066, y: 588 }, size, vp).left).toBe(778);
    expect(clampMenuPosition({ x: 1260, y: 780 }, { width: 210, height: 200 }, vp)).toEqual({ x: 1060, y: 590 });

    expect(resolveMascotFrame({ speaking: false, mood: 'normal', blinking: false, holdExpression: false })).toBe('closed');
    expect(resolveMascotFrame({ speaking: true, mood: 'normal', blinking: false, holdExpression: true })).toBe('talk');
    expect(resolveMascotFrame({ speaking: false, mood: 'happy', blinking: false, holdExpression: true })).toBe('happy');
    expect(resolveMascotFrame({ speaking: true, mood: 'shy', blinking: false, holdExpression: true, dragging: true })).toBe('lifted-side');

    const speechlessHtml = renderToStaticMarkup(
      createElement(MascotSprite, {
        speaking: false,
        mood: 'speechless',
        holdExpression: true,
        showSweat: true,
      }),
    );
    expect(speechlessHtml).toContain('data-active-frame="side"');
    expect(speechlessHtml).toContain('hsb-mascot-sweat-drop is-visible');
    expect((speechlessHtml.match(/visibility:visible/g) ?? []).length).toBe(1);
    expect((speechlessHtml.match(/visibility:hidden/g) ?? []).length).toBe(8);
  });

  it('设置与窄屏收起默认行为正确，且桥接状态可实时读取', () => {
    expect(DEFAULT_MASCOT_SETTINGS.enabled).toBe(false);
    expect('shareEditorContext' in DEFAULT_MASCOT_SETTINGS).toBe(false);
    expect(resolveEffectiveScale(DEFAULT_MASCOT_SETTINGS, false)).toBe(1);
    expect(resolveEffectiveScale(DEFAULT_MASCOT_SETTINGS, true)).toBe(0.72);
    expect(resolveSpriteSize(1)).toEqual({ width: 198, height: 202 });
    expect(loadMascotCollapsed(640)).toBe(true);

    const store = new Map<string, string>();
    vi.stubGlobal('window', {
      localStorage: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => void store.set(k, v),
        removeItem: (k: string) => void store.delete(k),
      },
    });
    try {
      saveMascotSettings({ ...DEFAULT_MASCOT_SETTINGS, chatterLevel: 'quiet' });
      expect(loadMascotSettings().chatterLevel).toBe('quiet');
      expect(setMascotEnabled(true).enabled).toBe(true);
      expect(setMascotEnabled(false).enabled).toBe(false);
    } finally {
      vi.unstubAllGlobals();
    }

    publishEditorMascotState({
      active: true,
      beatmapKey: 'k1',
      difficultyId: 'd1',
      difficultyVersion: 'Hard',
      issues: [],
    });
    expect(readLiveEditorMascotState().difficultyVersion).toBe('Hard');
    registerEditorMascotControls({
      seekToTime: () => {},
      openHelp: () => {},
      getLiveState: () => ({
        active: true,
        beatmapKey: 'k2',
        difficultyId: 'd2',
        difficultyVersion: 'Insane',
        issues: [],
      }),
    });
    expect(readLiveEditorMascotState().difficultyVersion).toBe('Insane');
    registerEditorMascotControls(null);
  });
});

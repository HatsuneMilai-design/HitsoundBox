import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { MascotSprite } from '@/components/mascot/MascotSprite';
import {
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
} from '@/components/mascot/mascotInteraction';
import {
  DEFAULT_MASCOT_SETTINGS,
  loadMascotCollapsed,
  resolveEffectiveScale,
} from '@/components/mascot/mascotSettings';

describe('网页端轻量品牌吉祥物「十云」', () => {
  it('网页端快捷入口按页面返回且不包含桌面专属或 AI 提问动作', () => {
    const edActions = getMascotQuickActions('editor', 'web');
    expect(edActions.some((a) => a.kind === 'open-mapset-tools')).toBe(true);
    expect(edActions.some((a) => a.kind === 'open-help')).toBe(true);
    expect(edActions.some((a) => a.kind === 'desktop-action')).toBe(false);

    const libActions = getMascotQuickActions('library', 'web');
    expect(libActions.some((a) => a.kind === 'navigate' && a.href === '/editor')).toBe(true);
    expect(libActions.some((a) => a.kind === 'desktop-action')).toBe(false);
  });

  it('台词、问候、吐槽与谱面提醒正常工作', () => {
    const normal = pickRandomMascotLine('library', null, () => 0.5);
    const next = pickRandomMascotLine('library', normal.text, () => 0.5);
    expect(next.text).not.toBe(normal.text);

    const greeting = pickVisitGreeting({
      username: 'Bob',
      previousSeenAt: new Date(Date.now() - 4 * 86_400_000).toISOString(),
      isGuest: false,
      platform: 'web',
    });
    expect(greeting?.absenceDays).toBeGreaterThanOrEqual(3);

    expect(pickSoundBanter({ name: 'kick.wav', action: 'audition' }, () => 0).text.length).toBeGreaterThan(0);
    expect(
      pickBeatmapIssueLine({
        kind: 'unsnapped-objects',
        signature: 'snap:3:a:100',
        count: 3,
        firstTimeMs: 100,
        summary: '脱拍',
      }).text,
    ).toContain('图集工具与自检');
  });

  it('连戳、拖拽摆动、窄屏默认收起和立绘渲染稳定', () => {
    expect(computeDragSwayDeg(12, 16, 0)).toBeGreaterThan(0);
    expect(nextPokeReaction([1000, 1100], 1200, () => 0).tier).toBe('shy');
    expect(loadMascotCollapsed(600)).toBe(true);
    expect(resolveEffectiveScale(DEFAULT_MASCOT_SETTINGS, false)).toBe(1);
    expect(resolveMascotFrame({ speaking: true, mood: 'normal', blinking: false, holdExpression: false })).toBe('talk');

    const html = renderToStaticMarkup(
      createElement(MascotSprite, {
        speaking: false,
        mood: 'happy',
        holdExpression: true,
      }),
    );
    expect(html).toContain('data-active-frame="happy"');
    expect((html.match(/visibility:visible/g) ?? []).length).toBe(1);
  });
});

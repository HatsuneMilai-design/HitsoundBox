// 弹窗过渡动画（2026-10-09 用户要求：全站瞬时弹窗都加过渡）。
// - nextPresence：关掉后先保留内容播出场动画（state=closed），播完再卸载；打开 / 换内容立即生效。
// - 动画类在 src/index.css；各自写的弹窗都要挂上（Radix 组件自带 tw-animate-css 进出场，不在此列）。

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { nextPresence, POPUP_EXIT_MS } from '@/lib/usePresence';

describe('nextPresence', () => {
  const closed = { kept: null, exiting: false };

  it('打开：立即显示（open）', () => {
    expect(nextPresence(closed, 'a')).toEqual({ kept: 'a', exiting: false });
  });

  it('关掉：保留上一份内容进入出场（closed），由计时器播完后清掉', () => {
    const open = { kept: 'a', exiting: false };
    expect(nextPresence(open, null)).toEqual({ kept: 'a', exiting: true });
    const exiting = { kept: 'a', exiting: true };
    expect(nextPresence(exiting, null)).toBe(exiting);
  });

  it('出场途中又打开 / 换成别的内容：立即回到 open 显示新的', () => {
    expect(nextPresence({ kept: 'a', exiting: true }, 'a')).toEqual({ kept: 'a', exiting: false });
    expect(nextPresence({ kept: 'a', exiting: false }, 'b')).toEqual({ kept: 'b', exiting: false });
  });

  it('没变化时返回同一个对象（不触发重渲染）', () => {
    const open = { kept: 'a', exiting: false };
    expect(nextPresence(open, 'a')).toBe(open);
    expect(nextPresence(closed, null)).toBe(closed);
  });

  it('出场时长短（不拖慢操作）', () => {
    expect(POPUP_EXIT_MS).toBeGreaterThanOrEqual(100);
    expect(POPUP_EXIT_MS).toBeLessThanOrEqual(200);
  });
});

const root = resolve(__dirname, '..');
const read = (p: string) => readFileSync(resolve(root, p), 'utf8');

describe('动画类与覆盖面', () => {
  const css = read('src/index.css');

  it('index.css 定义了进场 / 出场动画类，并在「减少动态效果」时关掉', () => {
    for (const cls of ['anim-overlay', 'anim-dialog', 'anim-menu', 'anim-popover', 'anim-pop', 'anim-drawer']) {
      expect(css, cls).toContain(`.${cls}`);
    }
    expect(css).toMatch(/\[data-state='closed'\]/);
    expect(css).toMatch(/prefers-reduced-motion[\s\S]*anim-/);
  });

  it('index.css 的 @import 全在最前面（CSS 规则：写在 @source 等语句后面的 @import 会被忽略——10-08 迁 Tailwind 4 后 tw-animate-css 因此失效，Radix 弹窗没有动画）', () => {
    const statements = css
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l.startsWith('@'));
    const firstOther = statements.findIndex((l) => !l.startsWith('@import'));
    const lastImport = statements.map((l) => l.startsWith('@import')).lastIndexOf(true);
    expect(statements).toContain("@import 'tw-animate-css';");
    expect(lastImport).toBeLessThan(firstOther);
  });

  it('自己写的弹窗都挂上了动画类', () => {
    const files: Record<string, string[]> = {
      'src/editor/EditorMenuBar.tsx': ['anim-menu'],
      'src/editor/LeaveDialog.tsx': ['anim-overlay', 'anim-dialog'],
      '../packages/shared/src/components/HelpDialog.tsx': ['anim-overlay', 'anim-dialog'],
      'src/editor/ShortcutsPanel.tsx': ['anim-overlay', 'anim-dialog'],
      'src/editor/AddSampleDialog.tsx': ['anim-overlay', 'anim-dialog'],
      '../packages/shared/src/editor/TimingPointPopover.tsx': ['anim-popover'],
      '../packages/shared/src/editor/QuickTimingAdd.tsx': ['anim-pop', 'anim-menu'],
      'src/editor/BeatmapLinkInput.tsx': ['anim-menu'],
    };
    for (const [file, classes] of Object.entries(files)) {
      const src = read(file);
      for (const c of classes) expect(src, `${file} ${c}`).toContain(c);
    }
    // EditorView 里的四个报告 / 选择对话框 + 拖入遮罩
    const ev = read('src/editor/EditorView.tsx');
    expect(ev.match(/anim-dialog/g)?.length ?? 0).toBeGreaterThanOrEqual(4);
    expect(ev.match(/anim-overlay/g)?.length ?? 0).toBeGreaterThanOrEqual(5);
  });
  it('首页替代社区后，编辑器链接历史保留关闭出场而非直接卸载', () => {
    const src = read('src/editor/BeatmapLinkInput.tsx');
    expect(src).toContain('usePresence(open ? history : null)');
    expect(src).toContain('data-state={presence.state}');
    expect(src).toContain('data-testid="beatmap-link-history"');
  });
});

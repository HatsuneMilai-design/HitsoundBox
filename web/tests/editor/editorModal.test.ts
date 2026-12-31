// 编辑器模态弹窗守卫（2026-10-11 交互审查）：任一编辑器弹窗 / 帮助 / 引导打开时，背后的快捷键与滚轮暂停。

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { EDITOR_BLOCKING_SELECTOR, editorInputBlocked, editorModalAttr } from '@/editor/editorModal';

const fakeRoot = (matches: string[]) => ({
  querySelector: (sel: string) => (sel.split(',').some((s) => matches.includes(s.trim())) ? ({} as Element) : null),
});

describe('editorModal', () => {
  it('编辑器模态框、帮助弹窗、新手引导任一存在即阻断', () => {
    expect(editorInputBlocked(fakeRoot([]))).toBe(false);
    expect(editorInputBlocked(fakeRoot(['[data-editor-modal="true"]']))).toBe(true);
    expect(editorInputBlocked(fakeRoot(['[data-help-dialog-active="true"]']))).toBe(true);
    expect(editorInputBlocked(fakeRoot(['[data-tutorial-active="true"]']))).toBe(true);
  });

  it('出场动画中不再阻断（背后立即恢复响应）', () => {
    expect(editorModalAttr('open')).toBe('true');
    expect(editorModalAttr(undefined)).toBe('true');
    expect(editorModalAttr('closed')).toBeUndefined();
  });

  it('选择器覆盖三类浮层', () => {
    expect(EDITOR_BLOCKING_SELECTOR).toContain('data-editor-modal');
    expect(EDITOR_BLOCKING_SELECTOR).toContain('data-help-dialog-active');
    expect(EDITOR_BLOCKING_SELECTOR).toContain('data-tutorial-active');
  });

  it('编辑器里每个自写模态弹窗都挂了守卫属性与 Esc 接管（防新增弹窗漏掉）', () => {
    const read = (p: string) => readFileSync(resolve(__dirname, '../../src/editor', p), 'utf8');
    const view = read('EditorView.tsx');
    for (const id of ['difficulty-dialog', 'import-report-dialog', 'export-report-dialog', 'import-warnings-dialog']) {
      expect(view, id).toContain(id);
    }
    // 四个内联弹窗的遮罩都带属性（每个 anim-overlay fixed 遮罩一处）
    const overlays = view.match(/anim-overlay fixed inset-0[^]*?>/g) ?? [];
    expect(overlays.length).toBeGreaterThanOrEqual(4);
    for (const o of overlays) expect(o, o.slice(0, 80)).toContain('EDITOR_MODAL_ATTR');
    expect(view.match(/useModalEscape\(/g)?.length ?? 0).toBeGreaterThanOrEqual(5); // 四个内联弹窗 + 拖入加音效浮窗
    expect(view).toContain('editorInputBlocked()');
    for (const f of ['AddSampleDialog.tsx', 'LeaveDialog.tsx']) expect(read(f), f).toContain('EDITOR_MODAL_ATTR');
    expect(read('LeaveDialog.tsx')).toContain('useModalEscape(');
    expect(read('LeaveDialog.tsx')).toContain("'离开前要保存吗？'");
    expect(read('LeaveDialog.tsx')).toContain("'放弃并加载' : '不保存'");
  });
});

// AddSampleDialog 结构测试（2026-10-08 自定义音效重做 阶段 3b；受控纯函数组件，直接调用走
// ReactElement 树）：显示拖入音效与自动命名、组 / 子音效 / 序号选择回调、已用序号快捷项、
// 同名替换提示、试听 / 确认 / 取消。

import { describe, expect, it, vi } from 'vitest';
import type { ReactElement, ReactNode } from 'react';
import { AddSampleDialog, type AddSampleDialogProps } from '@/editor/AddSampleDialog';

function flatten(node: ReactNode): ReactElement[] {
  const out: ReactElement[] = [];
  const walk = (n: ReactNode) => {
    if (n === null || n === undefined || typeof n === 'boolean') return;
    if (Array.isArray(n)) return n.forEach(walk);
    if (typeof n === 'object' && 'type' in (n as object)) {
      const el = n as ReactElement;
      out.push(el);
      walk((el.props as { children?: ReactNode }).children);
    }
  };
  walk(node);
  return out;
}

function allText(node: ReactNode): string {
  if (node === null || node === undefined || typeof node === 'boolean') return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(allText).join('');
  if (typeof node === 'object' && 'props' in (node as object)) return allText((node as ReactElement).props.children as ReactNode);
  return '';
}

const byId = (root: ReactElement, id: string) =>
  flatten(root).find((e) => (e.props as Record<string, unknown>)['data-testid'] === id);
const click = (el: ReactElement | undefined) => (el!.props as { onClick: (e?: unknown) => void }).onClick({ stopPropagation() {} });

function props(overrides: Partial<AddSampleDialogProps> = {}): AddSampleDialogProps {
  return {
    state: { entryKey: '/community/3|packs/clap.ogg', entryName: 'clap.ogg', bank: 'soft', name: 'hitclap', index: 2, applyToSelection: true },
    selectionCount: 2,
    usedIndices: [1, 2],
    fileName: 'soft-hitclap2.ogg',
    replaces: null,
    onChange: () => {},
    onAudition: () => {},
    onConfirm: () => {},
    onCancel: () => {},
    ...overrides,
  };
}

describe('AddSampleDialog', () => {
  it('显示拖入的音效名与自动命名的文件名', () => {
    const el = AddSampleDialog(props());
    expect(allText(byId(el, 'as-entry'))).toContain('clap.ogg');
    expect(allText(byId(el, 'as-filename'))).toContain('soft-hitclap2.ogg');
  });

  it('当前组 / 子音效高亮；点击回调 onChange', () => {
    const onChange = vi.fn();
    const el = AddSampleDialog(props({ onChange }));
    const picker = flatten(el).find(node => 'testIdPrefix' in (node.props as object))!;
    const bank = picker.props as { value: string; onValueChange: (value: string) => void };
    expect(bank.value).toBe('soft');
    expect((byId(el, 'as-name-hitclap')!.props as { className: string }).className).toContain('#ff66ab');
    bank.onValueChange('drum');
    expect(onChange).toHaveBeenCalledWith({ bank: 'drum' });
    click(byId(el, 'as-name-sliderslide'));
    expect(onChange).toHaveBeenCalledWith({ name: 'sliderslide' });
  });

  it('序号：输入框改数字（≥1）、已用序号快捷项、「新序号」= 最大已用 + 1', () => {
    const onChange = vi.fn();
    const el = AddSampleDialog(props({ onChange }));
    // 2026-10-11：序号框改为提交式（失焦 / 回车提交，见 CommitNumberInput）
    (byId(el, 'as-index')!.props as { onCommit: (n: number) => void }).onCommit(5);
    expect(onChange).toHaveBeenCalledWith({ index: 5 });
    (byId(el, 'as-index')!.props as { onCommit: (n: number) => void }).onCommit(0);
    expect(onChange).toHaveBeenCalledWith({ index: 1 });
    click(byId(el, 'as-index-chip-1'));
    expect(onChange).toHaveBeenCalledWith({ index: 1 });
    click(byId(el, 'as-index-new'));
    expect(onChange).toHaveBeenCalledWith({ index: 3 });
  });

  it('同名已存在 → 替换提示；否则无提示', () => {
    expect(byId(AddSampleDialog(props()), 'as-replace-warning')).toBeUndefined();
    const el = AddSampleDialog(props({ replaces: 'soft-hitclap2.wav' }));
    expect(allText(byId(el, 'as-replace-warning'))).toContain('soft-hitclap2.wav');
  });

  it('试听 / 加入 / 取消回调', () => {
    const onAudition = vi.fn();
    const onConfirm = vi.fn();
    const onCancel = vi.fn();
    const el = AddSampleDialog(props({ onAudition, onConfirm, onCancel }));
    click(byId(el, 'as-audition'));
    click(byId(el, 'as-confirm'));
    click(byId(el, 'as-cancel'));
    expect(onAudition).toHaveBeenCalled();
    expect(onConfirm).toHaveBeenCalled();
    expect(onCancel).toHaveBeenCalled();
  });
});

describe('AddSampleDialog：同时应用到选中物件（阶段 4）', () => {
  it('有选中 → 勾选框可用、显示选中数，切换回调 onChange({ applyToSelection })', () => {
    const onChange = vi.fn();
    const el = AddSampleDialog(props({ onChange }));
    const box = byId(el, 'as-apply')!;
    expect((box.props as { checked: boolean }).checked).toBe(true);
    expect((box.props as { disabled?: boolean }).disabled).toBe(false);
    expect(allText(byId(el, 'as-apply-label'))).toContain('2');
    (box.props as { onChange: (e: { target: { checked: boolean } }) => void }).onChange({ target: { checked: false } });
    expect(onChange).toHaveBeenCalledWith({ applyToSelection: false });
  });

  it('无选中 → 勾选框禁用且不勾', () => {
    const el = AddSampleDialog(
      props({ selectionCount: 0, state: { ...props().state, applyToSelection: false } }),
    );
    const box = byId(el, 'as-apply')!;
    expect((box.props as { disabled?: boolean }).disabled).toBe(true);
    expect((box.props as { checked: boolean }).checked).toBe(false);
  });
});

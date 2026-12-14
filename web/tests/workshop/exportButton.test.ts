import type { ReactElement, ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { WorkshopExportButton, type WorkshopExportMode } from '@/workshop/WorkshopExportButton';

function flatten(value: ReactNode): ReactElement<Record<string, unknown>>[] {
  if (Array.isArray(value)) return value.flatMap(flatten);
  if (!value || typeof value !== 'object' || !('props' in value)) return [];
  const element = value as ReactElement<Record<string, unknown>>;
  return [element, ...flatten(element.props.children as ReactNode)];
}
const labels: Record<WorkshopExportMode, string> = { single: '导出 WAV', zip: '打包导出', mix: '导出混音' };
function control(mode: WorkshopExportMode = 'single', disabled = false, menuDisabled = false) {
  const onExport = vi.fn(), onModeChange = vi.fn();
  const tree = WorkshopExportButton({ mode, label: labels[mode], disabled, menuDisabled, onExport, onModeChange });
  return { tree, nodes: flatten(tree), onExport, onModeChange };
}

describe('一体式工坊导出控件', () => {
  it('主操作和格式开关仍是两个明确按钮，但共用一个外轮廓', () => {
    const { tree, nodes, onExport } = control();
    expect(tree.props).toMatchObject({ role: 'group', 'aria-label': '音效导出', className: 'workshop-export' });
    const buttons = nodes.filter(node => node.type === 'button'); expect(buttons).toHaveLength(2);
    expect(buttons[0].props.className).toBe('workshop-export-main'); expect(buttons[1].props['aria-label']).toBe('选择导出方式');
    expect(buttons.every(button => button.props.type === 'button')).toBe(true);
    (buttons[0].props.onClick as () => void)(); expect(onExport).toHaveBeenCalledOnce();
  });
  it.each<WorkshopExportMode>(['single', 'zip', 'mix'])('格式%s保留标签、单选状态及真实切换回调', mode => {
    const { nodes, onModeChange, onExport } = control(mode);
    expect(nodes.some(node => node.type === 'span' && node.props.children === labels[mode])).toBe(true);
    const group = nodes.find(node => node.props.value === mode && typeof node.props.onValueChange === 'function')!;
    for (const value of ['single', 'zip', 'mix']) (group.props.onValueChange as (value: string) => void)(value);
    expect(onModeChange.mock.calls).toEqual([['single'], ['zip'], ['mix']]); expect(onExport).not.toHaveBeenCalled();
    expect(nodes.filter(node => ['single', 'zip', 'mix'].includes(String(node.props.value)) && !node.props.onValueChange)).toHaveLength(3);
  });
  it('主动作不可用不误伤格式菜单，两者各保留既有禁用条件', () => {
    const buttons = control('single', true, false).nodes.filter(node => node.type === 'button');
    expect(buttons[0].props.disabled).toBe(true); expect(buttons[1].props.disabled).toBe(false);
    expect(control('single', true, true).nodes.filter(node => node.type === 'button').every(node => node.props.disabled)).toBe(true);
  });
  it('按钮进度与取消入口相邻，禁用原因可被读屏关联而不阻塞状态播报', () => {
    const onCancel = vi.fn();
    const tree = WorkshopExportButton({ mode: 'zip', label: '生成 2/3', disabled: true, menuDisabled: true, busy: true, status: '正在打包音效 2/3', ariaLabel: '导出3条音效', onCancel, onExport() {}, onModeChange() {} });
    const nodes = flatten(tree), main = nodes.find(node => node.props.className === 'workshop-export-main')!;
    expect(main.props).toMatchObject({ 'aria-busy': true, 'aria-describedby': 'workshop-export-status' }); expect(tree.props['aria-busy']).toBeUndefined();
    expect(nodes.find(node => node.props.id === 'workshop-export-status')?.props.role).toBe('status');
    const cancel = nodes.find(node => node.props['aria-label'] === '取消导出')!; (cancel.props.onClick as () => void)(); expect(onCancel).toHaveBeenCalledOnce();
  });
  it('外框没有分裂间隙，不沿用大块粉色按钮，菜单保留三种真实导出方式', () => {
    const css = readFileSync('src/pages/WorkshopPage.css', 'utf8');
    expect(css).toMatch(/\.workshop-export\s*\{[^}]*gap:\s*0[; ]/);
    expect(css).toContain('.workshop-export-options::before'); expect(css).toContain('.workshop-export-menu [data-state=checked]');
    const page = readFileSync('src/pages/WorkshopPage.tsx', 'utf8'); expect(page).toContain('<WorkshopExportButton');
  });
});

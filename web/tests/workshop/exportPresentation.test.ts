import { describe, expect, it } from 'vitest';
import { exportPresentation, type ExportPresentationInput } from '@/workshop/exportPresentation';
const state = (changes: Partial<ExportPresentationInput> = {}): ExportPresentationInput => ({ mode: 'single', count: 3, available: true, importBusy: '', exportBusy: '', progress: null, cloudBusy: false, projectBusy: false, renderError: '', mixPending: false, analysisPending: false, mixReady: true, mixError: '', ...changes });

describe('导出范围、进度与禁用原因', () => {
  it('当前音效与勾选条数明确区分，不把未参与组合的当前条算作多选', () => {
    expect(exportPresentation(state()).label).toBe('当前 WAV');
    expect(exportPresentation(state({ mode: 'zip' })).label).toBe('ZIP · 3条');
    expect(exportPresentation(state({ mode: 'mix' })).label).toBe('混音 · 3条');
    expect(exportPresentation(state({ mode: 'single', count: 0 })).disabled).toBe(false);
  });
  it('空组合、未就绪、导入、云保存及工程操作都有具体原因，保留原禁用边界', () => {
    for (const changes of [{ mode: 'zip' as const, count: 0 }, { available: false }, { importBusy: '正在导入音效…' }, { cloudBusy: true }, { projectBusy: true }, { renderError: 'bad' }]) {
      const output = exportPresentation(state(changes)); expect(output.disabled).toBe(true); expect(output.status).not.toBe('');
    }
    expect(exportPresentation(state({ mode: 'zip', renderError: 'bad' })).disabled).toBe(false);
    expect(exportPresentation(state({ importBusy: '正在导入音效…' })).menuDisabled).toBe(false);
  });
  it('混音预检中与失败原因区分，完成后无需再次阻断导出', () => {
    const pending = exportPresentation(state({ mode: 'mix', mixReady: false, analysisPending: true })); expect(pending).toMatchObject({ disabled: true, busy: true, status: '正在检查混音' });
    expect(exportPresentation(state({ mode: 'mix', mixReady: false, mixError: 'bad' })).status).toContain('失败');
    expect(exportPresentation(state({ mode: 'mix', mixReady: true })).disabled).toBe(false);
  });
  it('进度数字不在旁边重复挤占取消空间，读屏名称仍包含当前进度', () => {
    const output = exportPresentation(state({ mode: 'zip', exportBusy: '正在打包音效 2/3…', progress: { done: 1, total: 3 } }));
    expect(output.status).toBe('正在打包音效'); expect(output.ariaLabel).toContain('生成 2/3');
  });
  it('生成期间按钮显示固定任务进度、禁用菜单，完成阶段不出现4/3等越界计数', () => {
    for (const [done, label] of [[0, '生成 1/3'], [1, '生成 2/3'], [3, '生成 3/3']] as const) expect(exportPresentation(state({ exportBusy: '正在打包音效…', progress: { done, total: 3 } }))).toMatchObject({ label, busy: true, disabled: true, menuDisabled: true });
    expect(exportPresentation(state({ exportBusy: '正在生成…' })).label).toBe('正在生成');
  });
});

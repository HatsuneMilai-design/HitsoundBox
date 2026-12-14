import type { WorkshopExportMode } from './WorkshopExportButton';

export interface ExportProgress { done: number; total: number }
export interface ExportPresentationInput {
  mode: WorkshopExportMode; count: number; available: boolean;
  importBusy: string; exportBusy: string; progress: ExportProgress | null;
  cloudBusy: boolean; projectBusy: boolean; renderError: string;
  mixPending: boolean; analysisPending: boolean; mixReady: boolean; mixError: string;
}
export function exportPresentation(input: ExportPresentationInput) {
  const { mode, count } = input;
  const label = mode === 'single' ? '当前 WAV' : `${mode === 'zip' ? 'ZIP' : '混音'} · ${count}条`;
  const ariaLabel = mode === 'single' ? '导出当前音效为 WAV' : mode === 'zip' ? `将${count}条已勾选音效打包为 ZIP` : `将${count}条已勾选音效混合导出为 WAV`;
  const menuDisabled = !input.available || !!input.exportBusy || input.cloudBusy || input.projectBusy;
  if (input.exportBusy) {
    const progress = input.progress, position = progress ? Math.min(progress.total, progress.done + 1) : 0;
    const progressLabel = progress ? `生成 ${position}/${progress.total}` : '正在生成';
    const status = input.exportBusy.replace(/\s+\d+\/\d+…?$/, '');
    return { label: progressLabel, ariaLabel: `${ariaLabel}，${progressLabel}`, status, disabled: true, menuDisabled, busy: true };
  }
  let status = '';
  if (!input.available) status = '工坊尚未就绪';
  else if (input.importBusy) status = input.importBusy;
  else if (input.cloudBusy) status = '正在保存到云端';
  else if (input.projectBusy) status = '正在处理完整工程';
  else if (mode !== 'single' && !count) status = '请勾选要导出的音效';
  else if (mode === 'single' && input.renderError) status = '波形生成失败，请先重试';
  else if (mode === 'mix' && (input.mixPending || input.analysisPending)) return { label: '检查混音', ariaLabel, status: '正在检查混音', disabled: true, menuDisabled, busy: true };
  else if (mode === 'mix' && !input.mixReady) status = input.mixError ? '混音检查失败，请重试' : '等待混音检查';
  return { label, ariaLabel, status, disabled: !!status, menuDisabled, busy: false };
}

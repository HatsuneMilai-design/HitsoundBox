import { ChevronDown, Download, LoaderCircle } from 'lucide-react';
import { DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from '../components/ui/dropdown-menu';

export type WorkshopExportMode = 'single' | 'zip' | 'mix';

/** 主动作与格式选择各自可操作，但视觉上共用一个完整外框。 */
export function WorkshopExportButton({ mode, label, disabled, menuDisabled, status = '', busy = false, ariaLabel, onCancel, onExport, onModeChange }: {
  mode: WorkshopExportMode;
  label: string;
  disabled: boolean;
  menuDisabled: boolean;
  status?: string;
  busy?: boolean;
  ariaLabel?: string;
  onCancel?: () => void;
  onExport(): void;
  onModeChange(mode: WorkshopExportMode): void;
}) {
  return <div className="workshop-export" role="group" aria-label="音效导出" data-busy={busy} data-testid="workshop-export-control">
    <button type="button" className="workshop-export-main" disabled={disabled} onClick={onExport} aria-label={ariaLabel} aria-busy={busy} aria-describedby={status ? 'workshop-export-status' : undefined}>
      {busy ? <LoaderCircle size={16} strokeWidth={1.8} aria-hidden="true" className="workshop-export-spinner" /> : <Download size={16} strokeWidth={1.8} aria-hidden="true" />}<span>{label}</span>
    </button>
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button type="button" className="workshop-export-options" aria-label="选择导出方式" disabled={menuDisabled}>
          <ChevronDown size={14} strokeWidth={1.8} aria-hidden="true" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" sideOffset={8} className="workshop-export-menu">
        <DropdownMenuRadioGroup value={mode} onValueChange={value => onModeChange(value as WorkshopExportMode)}>
          <DropdownMenuRadioItem value="single">当前音效 · WAV</DropdownMenuRadioItem>
          <DropdownMenuRadioItem value="zip">所选音效 · 独立 WAV 打包</DropdownMenuRadioItem>
          <DropdownMenuRadioItem value="mix">所选音效 · 合成为一个 WAV</DropdownMenuRadioItem>
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
    {status && <div id="workshop-export-status" className="workshop-export-status" role="status"><span title={status}>{status}</span>{onCancel && <button type="button" className="workshop-export-cancel" onClick={onCancel} aria-label="取消导出">取消</button>}</div>}
  </div>;
}

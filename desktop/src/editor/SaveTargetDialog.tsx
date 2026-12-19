import { useState } from 'react';
import { createPortal } from 'react-dom';
import { FolderOutput, HardDrive } from 'lucide-react';
import { HsbCheckbox } from '@/components/ui';
import type { PresenceState } from '../lib/usePresence';
import { EDITOR_MODAL_ATTR, editorModalAttr, useModalEscape } from './editorModal';
import type { LocalSaveTarget } from './useProjectOps';

export interface SaveTargetDialogProps {
  mapName: string;
  sourceFolderPath: string;
  onSelect: (target: LocalSaveTarget, dontRemindThisMap: boolean) => void;
  onCancel: () => void;
  presence?: PresenceState;
}

export function SaveTargetDialog(props: SaveTargetDialogProps) {
  const { mapName, sourceFolderPath, onSelect, onCancel, presence } = props;
  const [dontRemind, setDontRemind] = useState(false);

  useModalEscape(presence !== 'closed', onCancel, false);

  if (typeof document === 'undefined') return null;
  return createPortal(
    <div
      className="anim-overlay fixed inset-0 z-[200] flex items-center justify-center bg-black/60 p-4"
      {...{ [EDITOR_MODAL_ATTR]: editorModalAttr(presence) }}
      data-wheel-scroll
      data-state={presence ?? 'open'}
      onClick={onCancel}
    >
      <div
        role="dialog"
        aria-label="保存到..."
        className="anim-dialog w-[min(460px,100%)] rounded-xl border border-[#2f2c49] bg-[#151322] p-5 shadow-2xl shadow-black/60"
        data-state={presence ?? 'open'}
        onClick={(e) => e.stopPropagation()}
        data-testid="save-target-dialog"
      >
        <h2 className="text-[15px] font-semibold text-zinc-100">保存到...</h2>
        <p className="mt-1 truncate text-[12px] text-zinc-400" title={mapName}>
          {mapName}
        </p>

        <div className="mt-4 flex flex-col gap-2.5">
          <button
            type="button"
            className="flex w-full cursor-pointer items-start gap-3 rounded-lg border border-[#2f2c49] bg-[#1d1a2e] p-3.5 text-left transition-colors hover:border-[#ff66ab]/70 hover:bg-[#25213a]"
            onClick={() => onSelect('client', dontRemind)}
            data-testid="save-target-client"
          >
            <HardDrive size={18} className="mt-0.5 shrink-0 text-[#ff66ab]" />
            <div className="min-w-0 flex-1">
              <div className="text-[13px] font-medium text-zinc-100">Hitsound 客户端</div>
              <div className="mt-0.5 text-[12px] text-zinc-400">保存到客户端独立的 Songs 文件夹</div>
            </div>
          </button>

          <button
            type="button"
            className="flex w-full cursor-pointer items-start gap-3 rounded-lg border border-[#2f2c49] bg-[#1d1a2e] p-3.5 text-left transition-colors hover:border-[#ff66ab]/70 hover:bg-[#25213a]"
            onClick={() => onSelect('source', dontRemind)}
            data-testid="save-target-source"
          >
            <FolderOutput size={18} className="mt-0.5 shrink-0 text-[#66ccff]" />
            <div className="min-w-0 flex-1">
              <div className="text-[13px] font-medium text-zinc-100">保存到源路径</div>
              <div className="mt-0.5 truncate text-[12px] text-zinc-400" title={sourceFolderPath}>
                {sourceFolderPath}
              </div>
              <div className="mt-0.5 text-[11px] text-zinc-500">增量覆盖谱面与音效文件，保留原目录视频/故事板等其他文件</div>
            </div>
          </button>
        </div>

        <div className="mt-4 flex items-center justify-between gap-3">
          <HsbCheckbox
            size="sm"
            wrapperClassName="text-[12px] text-zinc-300"
            checked={dontRemind}
            onCheckedChange={(checked) => setDontRemind(checked)}
            data-testid="save-target-dont-remind"
          >
            本次不再提醒
          </HsbCheckbox>
          <button
            type="button"
            className="h-8 cursor-pointer rounded-md px-3.5 text-[12px] text-zinc-300 transition-colors hover:bg-[#28243c]"
            onClick={onCancel}
            data-testid="save-target-cancel"
          >
            取消
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}

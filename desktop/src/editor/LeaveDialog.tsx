// 离开编辑器确认（2026-10-08 用户要求：编辑过但没保存就换页面 / 后退时先问）。
// 保存并离开 = 显式保存；仅保留本机 = 暂存当前内容后离开，不清未保存状态、不上传；取消 / Esc = 留下。
// 上传进行中按钮禁用并显示进度（busy）。

import type { PresenceState } from '../lib/usePresence';
import { EDITOR_MODAL_ATTR, editorModalAttr, useModalEscape } from './editorModal';

export interface LeaveDialogProps {
  /** 当前文件名（标题行）。 */
  name: string;
  /** 进行中的提示（如「上传 3/12」）；null = 空闲。 */
  busy: string | null;
  onSave: () => void;
  onDiscard: () => void;
  onCancel: () => void;
  /** 进 / 出场（lib/usePresence；closed = 正在播出场，不再响应按键）。 */
  presence?: PresenceState;
  /** 接收文件的替换确认沿用同一保存／放弃／取消保护。 */
  action?: 'leave' | 'receive' | 'join-live';
}

const ghost =
  'h-9 cursor-pointer rounded-md px-4 text-[13px] text-zinc-300 transition-colors hover:bg-[#28243c] disabled:cursor-not-allowed disabled:opacity-40';
const primary =
  'h-9 cursor-pointer rounded-md bg-[#ff66ab] px-5 text-[13px] font-medium text-black transition-colors hover:bg-[#ff7fb8] disabled:cursor-not-allowed disabled:opacity-60';

export function LeaveDialog(props: LeaveDialogProps) {
  const { busy, onCancel } = props;
  // Esc = 取消；上传进行中只吞掉按键不关闭（原先 busy 时放行到全局「取消」清空背后选择，2026-10-11 交互审查）。
  useModalEscape(props.presence !== 'closed', onCancel, !!busy);

  return (
    <div
      className="anim-overlay fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
      {...{ [EDITOR_MODAL_ATTR]: editorModalAttr(props.presence) }}
      data-wheel-scroll
      data-state={props.presence ?? 'open'}
      onClick={() => !busy && onCancel()}
    >
      <div
        role="dialog"
        aria-label={props.action === 'join-live' ? '加入直播' : props.action === 'receive' ? '加载收到的地图' : '离开编辑器'}
        className="anim-dialog w-[min(440px,100%)] rounded-xl border border-[#2f2c49] bg-[#151322] p-5 shadow-2xl shadow-black/60"
        data-state={props.presence ?? 'open'}
        onClick={(e) => e.stopPropagation()}
        data-testid="leave-dialog"
      >
        <h2 className="text-[15px] font-semibold text-zinc-100">有没保存的修改</h2>
        <p className="mt-2 truncate text-[13px] leading-6 text-zinc-400">{props.name}</p>
        <p className="text-[13px] leading-6 text-zinc-400">{props.action === 'join-live' ? '加入直播前，要保存当前内容吗？' : props.action === 'receive' ? '加载收到的地图前，要保存当前内容吗？' : '离开前要保存吗？也可以仅保留在本机，返回时继续编辑，不会上传云端。'}</p>
        <div className="mt-5 flex flex-wrap justify-end gap-2">
          <button className={ghost} disabled={!!busy} onClick={onCancel} data-testid="leave-cancel">
            取消
          </button>
          <button className={`${ghost} text-[#ff8866]`} disabled={!!busy} onClick={props.onDiscard} data-testid="leave-discard">
            {props.action === 'join-live' ? '不保存' : props.action === 'receive' ? '放弃并加载' : '仅保留本机'}
          </button>
          <button className={primary} disabled={!!busy} onClick={props.onSave} data-testid="leave-save">
            {busy ?? (props.action === 'join-live' ? '保存' : props.action === 'receive' ? '保存并加载' : '保存并离开')}
          </button>
        </div>
      </div>
    </div>
  );
}

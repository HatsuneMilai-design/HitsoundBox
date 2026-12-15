// 提交式数字输入框（2026-10-11 交互审查）：打字过程只改本地草稿，失焦或回车才提交。
// 原先每敲一个字就提交并立即夹紧：拖入浮窗的序号框删掉个位数会被改回 1、光标停在 1 后，再输 3 变成 13；
// 红绿线浮窗的序号框每个字符都生成一条撤销记录、还会先短暂写入 0。
// 空白 / 非数字失焦时恢复原值、不提交；夹紧规则由调用方在 onCommit 里决定。

import { useState, type InputHTMLAttributes, type KeyboardEvent } from 'react';
import { parseDraftNumber } from './draftNumber';

export interface CommitNumberInputProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange' | 'type'> {
  value: number;
  /** 提交整数（已向下取整，未夹紧）。 */
  onCommit: (value: number) => void;
}

/** 外部值变化（点快捷项、撤销）时按 key 重建，草稿随之重置。 */
export function CommitNumberInput(props: CommitNumberInputProps) {
  return <DraftNumberInput key={props.value} {...props} />;
}

function DraftNumberInput({ value, onCommit, onBlur, onKeyDown, ...rest }: CommitNumberInputProps) {
  const [draft, setDraft] = useState(String(value));
  const commit = () => {
    const n = parseDraftNumber(draft);
    if (n === null || n === value) {
      setDraft(String(value));
      return;
    }
    onCommit(n);
    // 调用方夹紧后值没变（如序号 1 输 0）时 key 不变不会重建：手动回到当前值。
    setDraft(String(value));
  };
  return (
    <input
      {...rest}
      type="number"
      value={draft}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={(e) => {
        commit();
        onBlur?.(e);
      }}
      onKeyDown={(e: KeyboardEvent<HTMLInputElement>) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          commit();
        }
        onKeyDown?.(e);
      }}
    />
  );
}

export interface DecimalCommitInputProps
  extends Omit<InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange' | 'type'> {
  value: number;
  decimals?: number;
  onCommit: (value: number) => void;
}

function formatNumberDraft(value: number, decimals: number): string {
  if (!Number.isFinite(value)) return '0';
  return String(Number(value.toFixed(decimals)));
}

/** 支持小数的提交式输入框：打字只改本地草稿，失焦或回车提交。 */
export function DecimalCommitInput({ value, decimals = 2, ...rest }: DecimalCommitInputProps) {
  const formatted = formatNumberDraft(value, decimals);
  return <DecimalDraftInput key={formatted} value={value} formatted={formatted} {...rest} />;
}

function DecimalDraftInput({
  value,
  formatted,
  onCommit,
  onBlur,
  onKeyDown,
  ...rest
}: Omit<DecimalCommitInputProps, 'decimals'> & { formatted: string }) {
  const [draft, setDraft] = useState(formatted);
  const commit = () => {
    const text = draft.trim();
    if (!text || text === formatted) {
      setDraft(formatted);
      return;
    }
    const parsed = Number(text);
    if (!Number.isFinite(parsed) || parsed === value) {
      setDraft(formatted);
      return;
    }
    onCommit(parsed);
    setDraft(formatted);
  };
  return (
    <input
      {...rest}
      type="number"
      value={draft}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={(e) => {
        commit();
        onBlur?.(e);
      }}
      onKeyDown={(e: KeyboardEvent<HTMLInputElement>) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          commit();
        }
        onKeyDown?.(e);
      }}
    />
  );
}

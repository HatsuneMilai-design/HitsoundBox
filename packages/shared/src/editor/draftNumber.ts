// 提交式数字输入框的草稿解析（CommitNumberInput 用；单独成文件以满足 react-refresh 只导出组件的约束）。

/** 草稿 → 提交值（向下取整）；空白 / 非数字 = null（不提交）。 */
export function parseDraftNumber(text: string): number | null {
  if (text.trim() === '') return null;
  const n = Math.floor(Number(text));
  return Number.isFinite(n) ? n : null;
}

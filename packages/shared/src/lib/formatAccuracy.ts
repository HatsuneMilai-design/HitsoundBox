/** osu! statistics.accuracy 使用 0～1 比率，展示时转为两位小数的百分比。 */
export function formatAccuracy(accuracy: number | null | undefined): string | null {
  if (accuracy == null) return null;
  return `${(accuracy * 100).toFixed(2)}%`;
}

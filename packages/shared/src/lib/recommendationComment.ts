// 推荐语与推荐难度的共用工具（2026-10-12）：组件文件只导出组件（react-refresh 要求），常量与纯函数放这里。
import type { BeatmapDifficultyOption } from '../types';

/** 推荐语最长字数（按字符计），与后端 cloud/src/db.ts REC_COMMENT_MAX 一致。 */
export const REC_COMMENT_MAX = 200;

/** 推荐语字数：去首尾空白后按 Unicode 字符计（emoji 等算一个字，与后端一致）。 */
export const commentLength = (v: string) => [...v.trim()].length;

const MODE_LABEL: Record<string, string> = { osu: 'osu!', taiko: 'osu!taiko', fruits: 'osu!catch', mania: 'osu!mania' };

/** 难度下拉的显示文字：「Insane ★5.21」，非 standard 加模式前缀。 */
export function difficultyOptionLabel(d: BeatmapDifficultyOption): string {
  const stars = d.stars != null ? ` ★${d.stars.toFixed(2)}` : '';
  const mode = d.mode !== 'osu' ? `[${MODE_LABEL[d.mode] ?? d.mode}] ` : '';
  return `${mode}${d.version}${stars}`;
}

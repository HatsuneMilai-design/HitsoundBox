// 站内试听互斥（2026-10-11 交互审查）：音效卡片、全站搜索结果 ▶、推荐谱面预览三条播放路径
// 各自独立，原先会叠在一起响。任一路径开始播放前 claim，上一个不同来源的试听被停掉。

export type AuditionOwner =
  | 'sound-card'
  | 'library-audition'
  | 'mascot-audition'
  | 'beatmap-preview'
  | 'local-beatmap-preview'
  | 'workshop'
  | 'workshop-library';

let current: { owner: AuditionOwner; stop: () => void } | null = null;

/** 开始播放前调用：停掉其他来源正在播的试听，并登记自己的停止方法。 */
export function claimAudition(owner: AuditionOwner, stop: () => void): void {
  if (current && current.owner !== owner) {
    const prev = current;
    current = null;
    prev.stop();
  }
  current = { owner, stop };
}

/** 自己停了（播完 / 手动暂停）时调用，避免之后被误停。 */
export function releaseAudition(owner: AuditionOwner): void {
  if (current?.owner === owner) current = null;
}

/** 停掉任何正在播的试听（离开页面、进入编辑器）。 */
export function stopAllAuditions(): void {
  const prev = current;
  current = null;
  prev?.stop();
}

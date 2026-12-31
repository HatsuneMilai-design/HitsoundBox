// 底部整曲全览条「圆润地图标记头像」纯函数布局与聚合算法（零 DOM 依赖，便于单测）。

import type { LiveParticipant } from './protocol';
import { safeHttpUrl } from '../../lib/safeUrl';

export interface OverviewPinItem {
  clientId: string;
  username: string;
  color: string;
  avatarUrl: string | null;
  isHost: boolean;
  isSelf: boolean;
  isGuest: boolean;
  timeMs: number;
  /** 标记中心水平位置（已 clamp 到可视范围，避免半截裁切）。 */
  x: number;
  /** 对应时间点的原始水平位置。 */
  rawX: number;
  /** 是否正在查看与主播不同的难度。 */
  otherDifficulty?: boolean;
}

export interface OverviewPinCluster {
  id: string;
  x: number;
  primary: OverviewPinItem;
  members: OverviewPinItem[];
}

export const OVERVIEW_PIN_CLUSTER_GAP_PX = 22;

/** 解析成员头像 URL：游客始终返回 null（统一使用小人剪影）；已登录玩家优先服务端 avatar，其次按 osuId 拼装。 */
export function resolveParticipantAvatarUrl(
  participant: Pick<LiveParticipant, 'isGuest' | 'avatar' | 'osuId'>,
): string | null {
  if (participant.isGuest) return null;
  const safeAvatar = safeHttpUrl(participant.avatar, { httpsOnly: true });
  if (safeAvatar) {
    return safeAvatar;
  }
  if (typeof participant.osuId === 'number' && Number.isSafeInteger(participant.osuId) && participant.osuId > 0) {
    return `https://a.ppy.sh/${participant.osuId}`;
  }
  return null;
}

function comparePinPriority(a: OverviewPinItem, b: OverviewPinItem): number {
  if (a.isHost !== b.isHost) return a.isHost ? -1 : 1;
  if (a.isSelf !== b.isSelf) return a.isSelf ? -1 : 1;
  return a.username.localeCompare(b.username);
}

/** 将底部全览条上距离过近的成员标记自动聚合为簇（优先展示主播/自己 + "+N" 角标）。 */
export function clusterOverviewPinItems(
  items: readonly OverviewPinItem[],
  clusterGapPx = OVERVIEW_PIN_CLUSTER_GAP_PX,
): OverviewPinCluster[] {
  if (items.length === 0) return [];
  const sorted = [...items].sort((a, b) => a.x - b.x || comparePinPriority(a, b));
  const groups: OverviewPinItem[][] = [];

  for (const item of sorted) {
    const last = groups[groups.length - 1];
    if (!last || item.x - last[0].x > clusterGapPx) {
      groups.push([item]);
    } else {
      last.push(item);
    }
  }

  return groups.map((group) => {
    const members = [...group].sort(comparePinPriority);
    const primary = members[0];
    return {
      id: members.map((m) => m.clientId).join('|'),
      x: primary.x,
      primary,
      members,
    };
  });
}

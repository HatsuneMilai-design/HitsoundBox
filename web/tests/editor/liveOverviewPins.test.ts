import { describe, expect, it } from 'vitest';
import {
  clusterOverviewPinItems,
  resolveParticipantAvatarUrl,
  type OverviewPinItem,
} from '../../src/editor/live/liveOverviewPinsLayout';

function makePin(overrides: Partial<OverviewPinItem> & { clientId: string; x: number }): OverviewPinItem {
  return {
    username: overrides.clientId,
    color: '#38bdf8',
    avatarUrl: null,
    isHost: false,
    isSelf: false,
    isGuest: false,
    timeMs: 1000,
    rawX: overrides.x,
    ...overrides,
  };
}

describe('liveOverviewPinsLayout', () => {
  it('resolveParticipantAvatarUrl 游客始终返回 null，已登录优先 avatar 再回退 a.ppy.sh', () => {
    expect(resolveParticipantAvatarUrl({ isGuest: true, osuId: 123, avatar: 'https://a.ppy.sh/123' })).toBeNull();
    expect(resolveParticipantAvatarUrl({ isGuest: false, osuId: 123, avatar: 'https://cdn.example/u.png' })).toBe(
      'https://cdn.example/u.png',
    );
    expect(resolveParticipantAvatarUrl({ isGuest: false, osuId: 45678, avatar: null })).toBe('https://a.ppy.sh/45678');
    expect(resolveParticipantAvatarUrl({ isGuest: false, osuId: null, avatar: '' })).toBeNull();
  });

  it('clusterOverviewPinItems 将邻近标记聚合为簇，且优先以主播/自己作为主头像', () => {
    const clusters = clusterOverviewPinItems([
      makePin({ clientId: 'viewer-a', username: 'Alice', x: 100, color: '#38bdf8' }),
      makePin({ clientId: 'host', username: 'Host', x: 106, isHost: true, color: '#ff66ab' }),
      makePin({ clientId: 'self', username: 'Me', x: 112, isSelf: true, color: '#34d399' }),
      makePin({ clientId: 'viewer-far', username: 'Far', x: 240, color: '#fbbf24' }),
    ]);

    expect(clusters).toHaveLength(2);
    expect(clusters[0].primary.clientId).toBe('host');
    expect(clusters[0].x).toBe(106);
    expect(clusters[0].members.map((m) => m.clientId)).toEqual(['host', 'self', 'viewer-a']);
    expect(clusters[1].primary.clientId).toBe('viewer-far');
    expect(clusters[1].members).toHaveLength(1);
  });

  it('无主播在同一簇时优先展示自己', () => {
    const clusters = clusterOverviewPinItems([
      makePin({ clientId: 'viewer-a', username: 'Alice', x: 50 }),
      makePin({ clientId: 'self', username: 'Zed', x: 58, isSelf: true }),
    ]);

    expect(clusters).toHaveLength(1);
    expect(clusters[0].primary.clientId).toBe('self');
    expect(clusters[0].members.map((m) => m.clientId)).toEqual(['self', 'viewer-a']);
  });
});

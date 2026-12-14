import { beforeEach, describe, expect, it, vi } from 'vitest';
import { claimAudition, releaseAudition, stopAllAuditions } from '@/lib/audio/auditionGate';

describe('auditionGate：站内试听同时只响一个', () => {
  beforeEach(() => stopAllAuditions());

  it('换成另一种试听时停掉上一个', () => {
    const card = vi.fn();
    const preview = vi.fn();
    claimAudition('sound-card', card);
    claimAudition('beatmap-preview', preview);
    expect(card).toHaveBeenCalledTimes(1);
    expect(preview).not.toHaveBeenCalled();
  });

  it('同一来源再次 claim 不自我停止（来源内部自己处理切换）', () => {
    const a = vi.fn();
    claimAudition('library-audition', a);
    claimAudition('library-audition', vi.fn());
    expect(a).not.toHaveBeenCalled();
  });

  it('自己 release 之后不会再被别人停', () => {
    const card = vi.fn();
    claimAudition('sound-card', card);
    releaseAudition('sound-card');
    claimAudition('beatmap-preview', vi.fn());
    expect(card).not.toHaveBeenCalled();
  });

  it('release 只释放自己，不影响别的来源', () => {
    const preview = vi.fn();
    claimAudition('beatmap-preview', preview);
    releaseAudition('sound-card');
    stopAllAuditions();
    expect(preview).toHaveBeenCalledTimes(1);
  });
});

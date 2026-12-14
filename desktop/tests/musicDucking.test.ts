import { describe, expect, it, vi } from 'vitest';
import {
  DUCK_ATTACK_MS,
  DUCK_HOLD_MS,
  DUCK_LEVEL,
  DUCK_RELEASE_MS,
  MusicDuckingController,
  type MusicDuckTarget,
} from '@/lib/audio/musicDucking';

function makeManualClock() {
  let now = 0;
  let nextId = 1;
  const timers = new Map<number, { at: number; fn: () => void }>();
  return {
    clock: {
      now: () => now,
      setTimeout: (fn: () => void, ms: number) => {
        const id = nextId++;
        timers.set(id, { at: now + ms, fn });
        return id as unknown as ReturnType<typeof setTimeout>;
      },
      clearTimeout: (id: ReturnType<typeof setTimeout>) => {
        timers.delete(id as unknown as number);
      },
    },
    advance(ms: number) {
      const target = now + ms;
      while (true) {
        let earliest: { id: number; at: number; fn: () => void } | null = null;
        for (const [id, t] of timers) {
          if (t.at <= target && (!earliest || t.at < earliest.at)) {
            earliest = { id, at: t.at, fn: t.fn };
          }
        }
        if (!earliest) break;
        timers.delete(earliest.id);
        now = earliest.at;
        earliest.fn();
      }
      now = target;
    },
  };
}

describe('MusicDuckingController', () => {
  it('resolves immediately with zero delay when no music is playing', async () => {
    const manual = makeManualClock();
    const ctrl = new MusicDuckingController(manual.clock);
    const setDuckMultiplier = vi.fn();
    ctrl.registerMusicSource({ id: 'editor', isPlaying: () => false, setDuckMultiplier });

    let resolved = false;
    const p = ctrl.requestDuck('sfx-1').then(() => { resolved = true; });
    await p;
    expect(resolved).toBe(true);
    expect(setDuckMultiplier).not.toHaveBeenCalled();
    expect(ctrl.currentState).toBe('idle');
  });

  it('waits for attack ramp before resolving, holds after release, and ramps back up', async () => {
    const manual = makeManualClock();
    const ctrl = new MusicDuckingController(manual.clock);
    const calls: Array<{ mult: number; rampMs: number }> = [];
    const target: MusicDuckTarget = {
      id: 'editor',
      isPlaying: () => true,
      setDuckMultiplier: (mult, rampMs) => calls.push({ mult, rampMs }),
    };
    ctrl.registerMusicSource(target);

    let resolved = false;
    const p = ctrl.requestDuck('sfx-1').then(() => { resolved = true; });
    await Promise.resolve();
    expect(resolved).toBe(false);
    expect(ctrl.currentState).toBe('attacking');
    expect(calls).toEqual([{ mult: DUCK_LEVEL, rampMs: DUCK_ATTACK_MS }]);

    // Halfway through attack: still waiting so cached SFX cannot jump ahead
    manual.advance(DUCK_ATTACK_MS - 10);
    await Promise.resolve();
    expect(resolved).toBe(false);

    // Attack completes -> resolves so SFX can play
    manual.advance(10);
    await p;
    expect(resolved).toBe(true);
    expect(ctrl.currentState).toBe('ducked');

    // Release enters hold window; consecutive audition resolves immediately without re-waiting
    ctrl.releaseDuck('sfx-1');
    expect(ctrl.currentState).toBe('holding');
    manual.advance(DUCK_HOLD_MS / 2);

    let secondResolved = false;
    await ctrl.requestDuck('sfx-2').then(() => { secondResolved = true; });
    expect(secondResolved).toBe(true);
    expect(ctrl.currentState).toBe('ducked');
    expect(calls).toHaveLength(1);

    // Release second audition -> hold expires -> smooth release ramp -> idle
    ctrl.releaseDuck('sfx-2');
    manual.advance(DUCK_HOLD_MS);
    expect(ctrl.currentState).toBe('releasing');
    expect(calls).toEqual([
      { mult: DUCK_LEVEL, rampMs: DUCK_ATTACK_MS },
      { mult: 1, rampMs: DUCK_RELEASE_MS },
    ]);

    manual.advance(DUCK_RELEASE_MS);
    expect(ctrl.currentState).toBe('idle');
  });

  it('pauses registered background music when external music preview starts', () => {
    const ctrl = new MusicDuckingController();
    const pauseForExternalMusic = vi.fn();
    ctrl.registerMusicSource({
      id: 'editor',
      isPlaying: () => true,
      setDuckMultiplier: () => {},
      pauseForExternalMusic,
    });
    ctrl.pauseBackgroundMusic();
    expect(pauseForExternalMusic).toHaveBeenCalledTimes(1);
  });
});

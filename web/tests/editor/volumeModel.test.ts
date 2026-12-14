// 编辑区 Alt+滚轮音量（2026-10-08，逐条对照 lazer VolumeOverlay / VolumeMeter / ScrollAdjustsVolume）：
// 三条音量（主音量 / 音效 / 音乐）；隐藏时第一格只弹出（lazer Adjust：Hidden → Show）；显示中按用户规则
// 调整悬停的条，无悬停 = 主音量；每格 1%（adjust_step 0.01），连续调整加速 ×1.8 封顶 5、150ms 无操作复位；
// 触控板细粒度累计满 0.01 才落值；精度 0.01、范围 0–1；本机持久化。

import { describe, expect, it } from 'vitest';
import {
  DEFAULT_VOLUMES,
  VOLUME_STORAGE_KEY,
  VolumeAdjuster,
  altWheelTarget,
  loadVolumes,
  saveVolumes,
  wheelToAmount,
} from '@/editor/volume/volumeModel';

describe('wheelToAmount（浏览器 WheelEvent → lazer ScrollDelta）', () => {
  it('鼠标一格（像素 100 / 行 3）= ±1，上滚为正（增大）', () => {
    expect(wheelToAmount({ deltaY: -100, deltaMode: 0 })).toEqual({ amount: 1, precise: false });
    expect(wheelToAmount({ deltaY: 100, deltaMode: 0 })).toEqual({ amount: -1, precise: false });
    expect(wheelToAmount({ deltaY: -3, deltaMode: 1 })).toEqual({ amount: 1, precise: false });
  });

  it('触控板细粒度（不足一格）= precise', () => {
    const r = wheelToAmount({ deltaY: -4, deltaMode: 0 });
    expect(r.amount).toBeCloseTo(0.04, 9);
    expect(r.precise).toBe(true);
  });
});

describe('VolumeAdjuster（lazer VolumeMeter.adjust）', () => {
  function clock() {
    let t = 0;
    return { now: () => t, advance: (ms: number) => (t += ms) };
  }

  it('一格 = +1%；精度 0.01；范围钳到 0–1', () => {
    const c = clock();
    const a = new VolumeAdjuster(c.now);
    expect(a.adjust(0.5, 1, false)).toBe(0.51);
    c.advance(500);
    expect(a.adjust(0.5, -1, false)).toBe(0.49);
    c.advance(500);
    expect(a.adjust(1, 1, false)).toBe(1);
    c.advance(500);
    expect(a.adjust(0, -1, false)).toBe(0);
  });

  it('连续调整加速（×1.8，封顶 5）；150ms 无操作复位', () => {
    const c = clock();
    const a = new VolumeAdjuster(c.now);
    let v = 0.5;
    const steps: number[] = [];
    for (let i = 0; i < 6; i++) {
      const next = a.adjust(v, 1, false);
      steps.push(Math.round((next - v) * 100));
      v = next;
      c.advance(50);
    }
    // 倍率 1, 1.8, 3.24, 5.83→5, 5, 5 → 步长 1%, 2%, 3%, 5%, 5%, 5%（四舍五入到 0.01）
    expect(steps).toEqual([1, 2, 3, 5, 5, 5]);
    c.advance(200);
    expect(Math.round((a.adjust(0.5, 1, false) - 0.5) * 100)).toBe(1);
  });

  it('触控板细粒度：累计满 0.01 才落值', () => {
    const c = clock();
    const a = new VolumeAdjuster(c.now);
    let v = 0.5;
    v = a.adjust(v, 0.4, true);
    expect(v).toBe(0.5);
    c.advance(300);
    v = a.adjust(v, 0.7, true);
    expect(v).toBe(0.51);
  });
});

describe('altWheelTarget（lazer VolumeOverlay.Adjust + 用户规则）', () => {
  it('隐藏时第一格只弹出，不调整', () => {
    expect(altWheelTarget(false, null)).toEqual({ show: true, adjust: null });
    expect(altWheelTarget(false, 'music')).toEqual({ show: true, adjust: null });
  });

  it('显示中：悬停音效 / 音乐条 → 只调它；没悬停在条上 → 主音量', () => {
    expect(altWheelTarget(true, null)).toEqual({ show: true, adjust: 'master' });
    expect(altWheelTarget(true, 'effect')).toEqual({ show: true, adjust: 'effect' });
    expect(altWheelTarget(true, 'music')).toEqual({ show: true, adjust: 'music' });
    expect(altWheelTarget(true, 'master')).toEqual({ show: true, adjust: 'master' });
  });
});

describe('loadVolumes / saveVolumes（本机 localStorage）', () => {
  function storage(initial: Record<string, string> = {}) {
    const m = new Map(Object.entries(initial));
    return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), dump: () => m };
  }

  it('缺省 = 全 100%（与改动前响度一致）', () => {
    expect(DEFAULT_VOLUMES).toEqual({ master: 1, effect: 1, music: 1 });
    expect(loadVolumes(storage())).toEqual(DEFAULT_VOLUMES);
  });

  it('存取往返；坏数据 / 越界回退缺省或钳制', () => {
    const s = storage();
    saveVolumes(s, { master: 0.8, effect: 0.35, music: 0.6 });
    expect(loadVolumes(s)).toEqual({ master: 0.8, effect: 0.35, music: 0.6 });
    expect(loadVolumes(storage({ [VOLUME_STORAGE_KEY]: 'not json' }))).toEqual(DEFAULT_VOLUMES);
    expect(loadVolumes(storage({ [VOLUME_STORAGE_KEY]: JSON.stringify({ version: 1, master: 7, effect: -1, music: 'x' }) }))).toEqual({
      master: 1,
      effect: 0,
      music: 1,
    });
  });

  it('存储不可用（隐私模式抛错）不影响使用', () => {
    const broken = {
      getItem: () => {
        throw new Error('denied');
      },
      setItem: () => {
        throw new Error('denied');
      },
    };
    expect(loadVolumes(broken)).toEqual(DEFAULT_VOLUMES);
    expect(() => saveVolumes(broken, DEFAULT_VOLUMES)).not.toThrow();
  });
});

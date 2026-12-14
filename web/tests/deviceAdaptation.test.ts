import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEVICE_ADAPTATION_QUERY, deviceAdaptationEnabled } from '@/lib/useDeviceAdaptation';

afterEach(() => vi.unstubAllGlobals());

describe('手机／平板适配与电脑逻辑隔离', () => {
  it('没有浏览器时不会启用触控布局', () => {
    expect(deviceAdaptationEnabled()).toBe(false);
  });

  it.each([false, true])('按交互能力判断而非窗口宽度：%s', (matches) => {
    const matchMedia = vi.fn(() => ({ matches }));
    vi.stubGlobal('window', { matchMedia, innerWidth: matches ? 1366 : 390 });
    expect(deviceAdaptationEnabled()).toBe(matches);
    expect(matchMedia).toHaveBeenCalledWith(DEVICE_ADAPTATION_QUERY);
  });
});

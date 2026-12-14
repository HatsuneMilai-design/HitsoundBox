import { useSyncExternalStore } from 'react';

/** 手机／平板触控布局；电脑鼠标窗口缩窄时仍使用原有前端逻辑。 */
export const DEVICE_ADAPTATION_QUERY = '(hover: none) and (pointer: coarse)';

export function deviceAdaptationEnabled() {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    && window.matchMedia(DEVICE_ADAPTATION_QUERY).matches;
}

function subscribeDeviceAdaptation(notify: () => void) {
  const query = window.matchMedia(DEVICE_ADAPTATION_QUERY);
  query.addEventListener('change', notify);
  return () => query.removeEventListener('change', notify);
}

export function useDeviceAdaptation() {
  return useSyncExternalStore(subscribeDeviceAdaptation, deviceAdaptationEnabled, () => false);
}

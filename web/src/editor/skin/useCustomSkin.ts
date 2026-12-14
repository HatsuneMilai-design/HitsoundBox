import { useEffect, useSyncExternalStore } from 'react';
import { customSkinActions, getCustomSkinState, initializeCustomSkins, subscribeCustomSkinState } from './skinManager';

export { getCustomSkinRuntime, getSkinSampleUrl, subscribeSkinRuntime } from './skinManager';

export function useCustomSkin() {
  const state = useSyncExternalStore(subscribeCustomSkinState, getCustomSkinState, getCustomSkinState);
  useEffect(() => { void initializeCustomSkins(); }, []);
  return { ...state, ...customSkinActions };
}

export type CustomSkinController = ReturnType<typeof useCustomSkin>;

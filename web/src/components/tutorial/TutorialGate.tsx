import { useEffect, useState, useSyncExternalStore } from 'react';
import { useStore } from '@/store';
import {
  TUTORIAL_RESTART_EVENT,
  TUTORIAL_STEPS,
  cleanupLegacyTutorialKeys,
  isTutorialDone,
  isTutorialPage,
  markTutorialDone,
  tutorialKey,
  type TutorialPageId,
} from '@/lib/tutorial';
import Tutorial from './Tutorial';

const editorMounted = () => Boolean(document.querySelector('[data-tour="editor-file"]'));
const workshopMounted = () => Boolean(document.querySelector('[data-tour="workshop-rack"]'));
const noSubscription = () => () => {};
const subscribeEditorMount = (notify: () => void) => subscribeMount(editorMounted, notify);
const subscribeWorkshopMount = (notify: () => void) => subscribeMount(workshopMounted, notify);
const subscribeMount = (check: () => boolean, notify: () => void) => {
  if (check()) return () => {};
  const observer = new MutationObserver(() => {
    if (check()) { observer.disconnect(); notify(); }
  });
  observer.observe(document.body, { childList: true, subtree: true });
  return () => observer.disconnect();
};

/**
 * TutorialGate — 按页面分别触发的一次性教程。
 *
 * 首页／社区／个人主页沿用登录账号标记，编辑器允许 guest 并按身份隔离。
 * activeView 使用 App 实际显示页，切页或换号同步卸载；未完成不写标记。
 */
export default function TutorialGate({ activeView }: { activeView?: string } = {}) {
  const view = useStore((s) => s.view);
  const osuId = useStore((s) => s.user?.osu_id ?? null);
  const shownView = activeView ?? view;
  const page: TutorialPageId | null = isTutorialPage(shownView) && (osuId !== null || shownView === 'editor' || shownView === 'workshop') ? shownView : null;
  const identity = osuId ?? 'guest';
  const sessionKey = page ? tutorialKey(identity, page) : null;
  const [dismissedKey, setDismissedKey] = useState<string | null>(null);
  // DOM 就绪是外部状态；只在编辑器懒加载等待期间观察，挂载后立即断开。
  const lazyReady = useSyncExternalStore(
    shownView === 'editor' ? subscribeEditorMount
      : shownView === 'workshop' ? subscribeWorkshopMount
        : noSubscription,
    shownView === 'workshop' ? workshopMounted : editorMounted,
    () => false,
  );
  /** 帮助弹窗「重新看一遍教程」：清标记后派发事件，nonce 变化触发重估并强制重挂载 */
  const [nonce, setNonce] = useState(0);

  // v1 → v2：登录时顺带清理旧版教程标记
  useEffect(() => {
    if (osuId !== null) cleanupLegacyTutorialKeys(osuId);
  }, [osuId]);

  useEffect(() => {
    const onRestart = () => setNonce((n) => n + 1);
    window.addEventListener(TUTORIAL_RESTART_EVENT, onRestart);
    return () => window.removeEventListener(TUTORIAL_RESTART_EVENT, onRestart);
  }, []);

  const instanceKey = `${sessionKey}:${nonce}`;
  if (page === null || isTutorialDone(identity, page) || dismissedKey === instanceKey
    || ((page === 'editor' || page === 'workshop') && !lazyReady)) return null;

  return (
    <Tutorial
      key={instanceKey}
      steps={TUTORIAL_STEPS[page]}
      onDone={() => {
        markTutorialDone(identity, page);
        setDismissedKey(instanceKey);
      }}
    />
  );
}

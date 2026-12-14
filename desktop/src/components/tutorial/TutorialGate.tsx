import { useEffect, useState, useSyncExternalStore } from 'react';
import { useStore } from '@/store';
import {
  TUTORIAL_READY_ANCHOR,
  TUTORIAL_RESTART_EVENT,
  TUTORIAL_STEPS,
  canShowTutorial,
  cleanupLegacyTutorialKeys,
  isTutorialDone,
  markTutorialDone,
  tutorialKey,
  type TutorialPageId,
} from '@/lib/tutorial';
import Tutorial from './Tutorial';

const HIDDEN_ANCESTOR_SELECTOR =
  '.hsb-stage-slot.is-hidden, .hsb-stage-slot.is-exiting, [hidden], [aria-hidden="true"]';

function isAnchorVisible(selector: string): boolean {
  if (typeof document === 'undefined') return false;
  for (const el of document.querySelectorAll(selector)) {
    if (el.closest(HIDDEN_ANCESTOR_SELECTOR)) continue;
    const rect = el.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0) return true;
  }
  return false;
}

const noSubscription = () => () => {};
const alwaysFalse = () => false;

function makePageMount(page: TutorialPageId) {
  const selector = TUTORIAL_READY_ANCHOR[page];
  const check = () => isAnchorVisible(selector);
  const subscribe = (notify: () => void) => {
    if (check() || typeof document === 'undefined') return () => {};
    let done = false;
    const trigger = () => {
      if (done || !check()) return;
      done = true;
      observer.disconnect();
      cancelAnimationFrame(raf);
      notify();
    };
    const observer = new MutationObserver(trigger);
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['hidden', 'class', 'aria-hidden'],
    });
    const raf = requestAnimationFrame(trigger);
    return () => {
      done = true;
      cancelAnimationFrame(raf);
      observer.disconnect();
    };
  };
  return { check, subscribe };
}

const PAGE_MOUNTS: Record<TutorialPageId, ReturnType<typeof makePageMount>> = {
  library: makePageMount('library'),
  editor: makePageMount('editor'),
  workshop: makePageMount('workshop'),
  beatmaps: makePageMount('beatmaps'),
  profile: makePageMount('profile'),
};

/**
 * TutorialGate — 按页面分别触发的一次性引导。
 *
 * 个人主页仅登录后触发；音效库、编辑器、工坊、本地谱面库均支持游客与登录账号并按身份隔离。
 * 配合桌面端 Keep-Alive 槽位，等待当前页真实可见锚点就绪后再显示引导。
 */
export default function TutorialGate({ activeView }: { activeView?: string } = {}) {
  const view = useStore((s) => s.view);
  const osuId = useStore((s) => s.user?.osu_id ?? null);
  const shownView = activeView ?? view;
  const page: TutorialPageId | null = canShowTutorial(shownView, osuId) ? shownView : null;
  const identity = osuId ?? 'guest';
  const sessionKey = page ? tutorialKey(identity, page) : null;
  const [dismissedKey, setDismissedKey] = useState<string | null>(null);

  const pageReady = useSyncExternalStore(
    page ? PAGE_MOUNTS[page].subscribe : noSubscription,
    page ? PAGE_MOUNTS[page].check : alwaysFalse,
    alwaysFalse,
  );
  /** 帮助弹窗「重新看一遍本页引导」：清标记后派发事件，nonce 变化触发重估并强制重挂载 */
  const [nonce, setNonce] = useState(0);

  // 清理旧版教程标记（含 v1–v4）
  useEffect(() => {
    cleanupLegacyTutorialKeys(osuId);
  }, [osuId]);

  useEffect(() => {
    const onRestart = () => setNonce((n) => n + 1);
    window.addEventListener(TUTORIAL_RESTART_EVENT, onRestart);
    return () => window.removeEventListener(TUTORIAL_RESTART_EVENT, onRestart);
  }, []);

  const instanceKey = `${sessionKey}:${nonce}`;
  if (page === null || isTutorialDone(identity, page) || dismissedKey === instanceKey || !pageReady) {
    return null;
  }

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

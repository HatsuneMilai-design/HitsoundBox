import { useDeviceAdaptation } from '@/lib/useDeviceAdaptation';
import { useEffect, useState } from 'react';
import { CircleHelp } from 'lucide-react';
import { useStore, type View } from '@/store';
import { getDesktopShell, subscribeDesktopHostMessages } from '@/lib/desktopBridge';
import { TUTORIAL_RESTART_EVENT, canShowTutorial, resetTutorial } from '@/lib/tutorial';
import { PAGE_HELP_CONTENT, resolveHelpView } from '@/lib/pageHelp';
import { HelpDialog } from '@/components/HelpDialog';
import { usePresence } from '@/lib/usePresence';

/**
 * HelpButton — 非编辑器页面的帮助弹窗控制器。
 * 桌面客户端隐藏右下角浮动按钮，统一由左侧边栏底部头像菜单「帮助」通过 openHelp 消息呼出。
 * 切换页面时自动收起旧弹窗，避免展示错页内容。
 */
export default function HelpButton() {
  const adaptDevice = useDeviceAdaptation();
  const view = useStore((s) => s.view);
  const viewUserId = useStore((s) => s.viewUserId);
  const osuId = useStore((s) => s.user?.osu_id ?? null);
  const resolvedView = resolveHelpView(view, viewUserId, osuId);
  const [openView, setOpenView] = useState<View | null>(null);

  useEffect(() => {
    return subscribeDesktopHostMessages((msg) => {
      if (msg.type === 'openHelp') {
        const state = useStore.getState();
        if (state.view === 'editor') return;
        setOpenView(resolveHelpView(state.view, state.viewUserId, state.user?.osu_id ?? null));
      } else if (msg.type === 'closeHelp' || msg.type === 'hostDeactivated') {
        setOpenView(null);
      }
    }, ['openHelp', 'closeHelp', 'hostDeactivated']);
  }, []);

  const open = openView === resolvedView && resolvedView !== 'editor';
  const presence = usePresence(open ? resolvedView : null);
  const helpView = presence.value ?? resolvedView;
  const content = PAGE_HELP_CONTENT[helpView === 'editor' ? 'library' : helpView];

  return (
    <>
      {!getDesktopShell()?.hideHelpButton && (
        <button
          onClick={() => setOpenView(resolvedView)}
          title="本页使用方法"
          aria-label="本页使用方法"
          className={
            adaptDevice
              ? 'fixed bottom-5 right-5 z-40 flex h-10 w-10 items-center justify-center rounded-full bg-[#FF66AB] text-[var(--hsb-on-accent,#2a0f1f)] shadow-[0_4px_16px_rgba(255,102,171,0.45)] transition-[background-color,border-color,color,box-shadow,opacity,transform] hover:scale-105 hover:bg-[#ff7fb6] active:scale-95'
              : 'fixed bottom-5 right-5 z-80 flex h-10 w-10 items-center justify-center rounded-full bg-[#FF66AB] text-[var(--hsb-on-accent,#2a0f1f)] shadow-[0_4px_16px_rgba(255,102,171,0.45)] transition-[background-color,border-color,color,box-shadow,opacity,transform] hover:scale-105 hover:bg-[#ff7fb6] active:scale-95'
          }
        >
          <CircleHelp size={18} />
        </button>
      )}

      {presence.value !== null && (
        <HelpDialog
          key={helpView}
          title={content.title}
          intro={content.intro}
          sections={content.sections}
          presence={presence.state}
          onClose={() => setOpenView(null)}
          onRestart={
            canShowTutorial(helpView, osuId)
              ? () => {
                  resetTutorial(osuId ?? 'guest', helpView);
                  window.dispatchEvent(new Event(TUTORIAL_RESTART_EVENT));
                }
              : undefined
          }
          restartLabel="重新看一遍本页引导"
        />
      )}
    </>
  );
}

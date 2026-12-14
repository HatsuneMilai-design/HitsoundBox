// 编辑器帮助沿用全站共享外壳；内容和快捷键仍来自helpContent。
import { HelpDialog } from '@/components/HelpDialog';
import type { PresenceState } from '@/lib/usePresence';
import { EDITOR_HELP } from './helpContent';

interface EditorHelpDialogProps {
  onClose: () => void;
  presence?: PresenceState;
  onRestartTutorial?: () => void;
}

export function EditorHelpDialog({ onClose, presence = 'open', onRestartTutorial }: EditorHelpDialogProps) {
  return (
    <HelpDialog
      title="编辑器帮助"
      sections={EDITOR_HELP}
      onClose={onClose}
      presence={presence}
      onRestart={onRestartTutorial}
      restartLabel="重新看一遍本页引导"
    />
  );
}

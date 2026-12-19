import * as React from 'react';
import { Button } from './button';
import { Input } from './input';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from './dialog';
import './hsb-controls.css';

import { currentRequest, settle, subscribe, type QueueEntry } from './confirm-queue';

/** 全局挂载点：放在 desktop/web 的 App.tsx 根节点，与 <Toaster /> 并列。 */
export function ConfirmDialogHost() {
  const current = React.useSyncExternalStore(subscribe, currentRequest, () => null);
  return current ? <RequestDialog key={current.id} current={current} /> : null;
}

function RequestDialog({ current }: { current: QueueEntry }) {
  const [promptValue, setPromptValue] = React.useState(
    current.kind === 'prompt' ? current.options.defaultValue ?? '' : '',
  );
  const settleCurrent = (confirmed: boolean) => settle(current, confirmed, promptValue);
  const isConfirm = current.kind === 'confirm';
  const isPrompt = current.kind === 'prompt';
  const title = current.options.title ?? (isPrompt ? '请输入' : isConfirm ? '请确认操作' : '提示');
  const confirmLabel = current.options.confirmLabel ?? (isConfirm || isPrompt ? '确定' : '知道了');
  const cancelLabel = isConfirm || isPrompt ? (current.options.cancelLabel ?? '取消') : undefined;
  const isDanger = current.options.tone === 'danger';

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) settleCurrent(false);
      }}
    >
      <DialogContent
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          if (!currentRequest() && current.trigger?.isConnected) current.trigger.focus();
        }}
        overlayClassName="z-[210]"
        className="hsb-confirm-dialog z-[210]"
        data-editor-modal="true"
        data-testid="hsb-confirm-dialog"
      >
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription className="hsb-confirm-description">
            {current.options.description}
          </DialogDescription>
        </DialogHeader>
        {isPrompt && (
          <Input
            autoFocus
            value={promptValue}
            placeholder={current.options.placeholder}
            data-testid="hsb-confirm-input"
            onChange={(event) => setPromptValue(event.target.value)}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing || event.keyCode === 229) return;
              if (event.key === 'Enter') {
                event.preventDefault();
                settleCurrent(true);
              }
            }}
          />
        )}
        <DialogFooter>
          {(isConfirm || isPrompt) && (
            <Button
              type="button"
              variant="outline"
              data-testid="hsb-confirm-cancel"
              onClick={() => settleCurrent(false)}
            >
              {cancelLabel}
            </Button>
          )}
          <Button
            type="button"
            variant={isDanger ? 'destructive' : 'default'}
            data-testid="hsb-confirm-ok"
            onClick={() => settleCurrent(true)}
          >
            {confirmLabel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

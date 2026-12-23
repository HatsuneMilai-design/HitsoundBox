import { useRef, useState } from 'react';
import { AlertTriangle, Download } from 'lucide-react';
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  HsbCheckbox,
} from '@/components/ui';
import {
  detectUnsupportedAudioBrowser,
  dismissBrowserAudioWarning,
  isBrowserAudioWarningDismissed,
  type UnsupportedAudioBrowser,
} from '@/lib/browserCompatibility';

export interface BrowserCompatibilityWarningProps {
  initialBrowser?: UnsupportedAudioBrowser | null;
  onOpenChange?: (open: boolean) => void;
  onOpenDownload?: () => void;
}

const BROWSER_LABELS: Record<UnsupportedAudioBrowser, string> = {
  firefox: 'Zen / Firefox（Gecko 内核）',
  safari: 'Safari（WebKit 内核）',
};

export default function BrowserCompatibilityWarning({
  initialBrowser,
  onOpenChange,
  onOpenDownload,
}: BrowserCompatibilityWarningProps) {
  const [browser] = useState<UnsupportedAudioBrowser | null>(() => {
    if (initialBrowser !== undefined) return initialBrowser;
    if (isBrowserAudioWarningDismissed()) return null;
    return detectUnsupportedAudioBrowser();
  });
  const [open, setOpen] = useState<boolean>(browser !== null);
  const closing = useRef(false);
  const [dontShowAgain, setDontShowAgain] = useState(false);

  if (!browser) return null;

  const close = () => {
    if (dontShowAgain) dismissBrowserAudioWarning();
    closing.current = true;
    setOpen(false);
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) close();
      }}
    >
      <DialogContent
        onCloseAutoFocus={() => {
          // Wait for Radix to release focus before mounting the tutorial.
          if (closing.current) onOpenChange?.(false);
        }}
        className="border-amber-500/30 bg-[#141320] text-zinc-100 sm:max-w-md"
        data-testid="browser-audio-warning-dialog"
      >
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-base font-semibold text-amber-300">
            <AlertTriangle className="size-4.5 shrink-0 text-amber-400" aria-hidden="true" />
            <span>浏览器音频兼容性提示</span>
          </DialogTitle>
          <DialogDescription className="pt-1 text-[13px] leading-relaxed text-zinc-300">
            检测到你当前正在使用 <span className="font-medium text-zinc-100">{BROWSER_LABELS[browser]}</span>。
            这类浏览器内核对 Web Audio 音频兼容性较差，可能会出现
            <span className="font-medium text-amber-200">音频偏移、波形错位和播放卡顿</span>
            等问题。建议使用 <span className="font-medium text-zinc-100">Microsoft Edge</span> 或{' '}
            <span className="font-medium text-zinc-100">Google Chrome</span> 浏览器，或直接下载桌面客户端，以体验最佳效果。
          </DialogDescription>
        </DialogHeader>

        <div className="flex items-center pt-1">
          <HsbCheckbox
            size="sm"
            checked={dontShowAgain}
            onCheckedChange={setDontShowAgain}
            label="不再提示"
            data-testid="browser-audio-warning-dont-show"
          />
        </div>

        <DialogFooter className="gap-2 sm:justify-end">
          {onOpenDownload && (
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                close();
                onOpenDownload();
              }}
              data-testid="browser-audio-warning-download"
            >
              <Download className="size-3.5" aria-hidden="true" />
              下载桌面端
            </Button>
          )}
          <Button
            type="button"
            onClick={close}
            className="bg-[#ff66ab] text-white hover:bg-[#ff66ab]/90"
            data-testid="browser-audio-warning-dismiss"
          >
            我知道了，继续使用
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

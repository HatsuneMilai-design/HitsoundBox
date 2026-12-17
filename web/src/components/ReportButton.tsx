/**
 * Phase I2: report (举报) button + dialog. Used on the library detail header
 * (targetType='library') and per comment row (targetType='comment').
 * Guests get a login toast; duplicates come back as the server's 409 message.
 */
import { useState } from 'react';
import { Flag, Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import { useStore } from '@/store';
import { submitReportApi } from '@/lib/api';
import type { ReportKind } from '@/types';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from '@/components/ui/dialog';

const KINDS: { value: ReportKind; label: string }[] = [
  { value: 'spam', label: '垃圾 / 灌水' },
  { value: 'inappropriate', label: '不当内容' },
  { value: 'copyright', label: '侵权 / 未授权转载' },
  { value: 'other', label: '其他' },
];

export function ReportButton({
  targetType,
  targetId,
  size = 12,
  className = '',
}: {
  targetType: 'library' | 'comment';
  targetId: number;
  size?: number;
  className?: string;
}) {
  const user = useStore((s) => s.user);
  const [open, setOpen] = useState(false);
  const [kind, setKind] = useState<ReportKind>('spam');
  const [description, setDescription] = useState('');
  const [busy, setBusy] = useState(false);

  const onClick = (e: React.MouseEvent) => {
    e.stopPropagation();
    e.preventDefault();
    if (!user) {
      toast.info('登录后才能举报');
      return;
    }
    setOpen(true);
  };

  const submit = async () => {
    if (busy) return;
    setBusy(true);
    try {
      await submitReportApi({ targetType, targetId, kind, description: description.trim() });
      toast.success('已提交举报，感谢反馈');
      setOpen(false);
      setDescription('');
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '举报失败');
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <button
        onClick={onClick}
        title="举报"
        className={`text-zinc-600 transition-[background-color,border-color,color,box-shadow,opacity,transform] cursor-pointer hover:text-amber-300 active:scale-90 ${className}`}
      >
        <Flag size={size} />
      </button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="border-[#28243c] bg-[#12111f] text-white">
          <DialogHeader>
            <DialogTitle className="text-sm">
              举报{targetType === 'library' ? '音效库' : '评论'}
            </DialogTitle>
            <DialogDescription className="text-xs">
              举报会进入管理员队列；同一对象在处理期间只能举报一次。
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-2">
            <div className="flex flex-wrap gap-1.5">
              {KINDS.map((k) => (
                <button
                  key={k.value}
                  aria-pressed={kind === k.value}
                  onClick={() => setKind(k.value)}
                  className={`rounded-full px-2.5 py-1 text-[11px] transition-[background-color,border-color,color,box-shadow,opacity,transform] cursor-pointer active:scale-95 ${
                    kind === k.value
                      ? 'bg-[#FF66AB] text-[var(--hsb-on-accent,#2a0f1f)]'
                      : 'bg-[#28243c] text-zinc-400 hover:bg-[#342f4e] hover:text-white'
                  }`}
                >
                  {k.label}
                </button>
              ))}
            </div>
            <Input
              value={description}
              maxLength={500}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="补充说明（可选，≤500 字）…"
              className="border-[#28243c] bg-[#0e0d18] text-xs"
            />
          </div>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setOpen(false)}>取消</Button>
            <Button
              className="bg-[#FF66AB] text-[var(--hsb-on-accent,#2a0f1f)] hover:bg-[#ff7fb6]"
              disabled={busy}
              onClick={() => void submit()}
            >
              {busy ? <Loader2 size={12} className="animate-spin" /> : '提交举报'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

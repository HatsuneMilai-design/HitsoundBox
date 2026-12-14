import { Fragment, useEffect, useRef, useState } from 'react';
import { RotateCcw, X } from 'lucide-react';
import type { PresenceState } from '../lib/usePresence';

interface HelpItem { keys?: string[]; term?: string; desc: string }
export interface HelpDialogSection { id: string; title: string; intro?: string; items: HelpItem[] }
interface HelpDialogProps {
  title: string;
  intro?: string;
  sections: HelpDialogSection[];
  onClose: () => void;
  presence?: PresenceState;
  onRestart?: () => void;
  restartLabel?: string;
}

const kbd = 'inline-flex min-w-[22px] items-center justify-center rounded-md border border-b-2 border-[#3c375b] bg-[#201e31] px-1.5 py-px font-sans text-[11px] leading-5 text-zinc-200';
const focusable = 'button:not([disabled]), a[href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

function Keys({ keys }: { keys: string[] }) {
  return (
    <span className="flex flex-wrap items-center gap-1">
      {keys.map((combo, i) => (
        <Fragment key={combo}>
          {i > 0 && <span className="text-[11px] text-zinc-600">/</span>}
          <span className="inline-flex items-center gap-0.5">
            {combo.split('+').map((key, j) => (
              <Fragment key={`${key}-${j}`}>
                {j > 0 && <span className="text-[10px] text-zinc-600">+</span>}
                <kbd className={kbd}>{key}</kbd>
              </Fragment>
            ))}
          </span>
        </Fragment>
      ))}
    </span>
  );
}

/** 全站帮助共用编辑器的分节外壳，Presence由调用方控制。 */
export function HelpDialog({ title, intro, sections, onClose, presence = 'open', onRestart, restartLabel = '重看引导' }: HelpDialogProps) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef(onClose);
  const [active, setActive] = useState(sections[0]?.id ?? '');

  useEffect(() => { closeRef.current = onClose; }, [onClose]);
  useEffect(() => {
    if (presence === 'closed') return;
    const dialog = dialogRef.current;
    const previousFocus = typeof document === 'undefined' ? null : document.activeElement as HTMLElement | null;
    const focusFirst = () => dialog?.querySelector<HTMLElement>(focusable)?.focus();
    const inactive = () => dialog !== null && dialog.getAttribute('data-help-dialog-active') !== 'true';
    focusFirst();
    const onKey = (event: KeyboardEvent) => {
      if (inactive()) return;
      // 捕获阶段保护编辑器快捷键；保留按钮的浏览器默认键盘激活。
      event.stopPropagation();
      if (event.key === 'Escape') {
        event.preventDefault();
        closeRef.current();
      } else if (event.key === 'Tab') {
        const buttons = [...(dialog?.querySelectorAll<HTMLElement>(focusable) ?? [])]
          .filter((element) => element.getClientRects().length > 0);
        const first = buttons[0];
        const last = buttons[buttons.length - 1];
        if (!first || !last || typeof document === 'undefined') return;
        const focused = document.activeElement;
        if (event.shiftKey ? focused === first || !dialog?.contains(focused) : focused === last || !dialog?.contains(focused)) {
          event.preventDefault();
          (event.shiftKey ? last : first).focus();
        }
      }
    };
    const onFocus = (event: FocusEvent) => {
      // 新教程的layout聚焦可能先于本窗口的passive cleanup；closed DOM立即解除圈定。
      if (inactive()) return;
      if (dialog && !dialog.contains(event.target as Node | null)) focusFirst();
    };
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('focusin', onFocus);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('focusin', onFocus);
      // 重看引导已聚焦新弹窗时，不抢走其焦点。
      if (typeof document !== 'undefined'
        && (dialog?.contains(document.activeElement) || document.activeElement === document.body)) previousFocus?.focus();
    };
  }, [presence]);

  /** 最后一个顶端已滚过视口上沿24px的节；滚到底时直接高亮最后一节。 */
  const onScroll = () => {
    const box = scrollRef.current;
    if (!box) return;
    const top = box.getBoundingClientRect().top + 24;
    let current = sections[0]?.id ?? '';
    for (const element of box.querySelectorAll<HTMLElement>('[data-help-section]')) {
      if (element.getBoundingClientRect().top <= top) current = element.dataset.helpSection ?? current;
    }
    if (box.scrollTop + box.clientHeight >= box.scrollHeight - 2) current = sections[sections.length - 1]?.id ?? current;
    setActive(current);
  };
  const jump = (id: string) => {
    const box = scrollRef.current;
    const element = box?.querySelector<HTMLElement>(`[data-help-section="${id}"]`);
    if (!box || !element) return;
    box.scrollTo({ top: element.offsetTop - 16, behavior: 'smooth' });
    setActive(id);
  };

  return (
    <div className="anim-overlay fixed inset-0 z-90 flex items-center justify-center bg-black/60 p-4" data-state={presence} onClick={onClose}>
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        data-state={presence}
        data-help-dialog-active={presence === 'closed' ? undefined : 'true'}
        className="anim-dialog flex h-[min(680px,88vh)] w-[min(860px,100%)] flex-col overflow-hidden rounded-xl border border-[#2f2c49] bg-[#151322] shadow-2xl shadow-black/60"
        onClick={(event) => event.stopPropagation()}
        data-wheel-scroll
        data-testid="help-dialog"
      >
        <header className="flex items-start justify-between gap-4 border-b border-[#28243c] px-5 py-3">
          <div>
            <h2 className="text-[15px] font-semibold text-zinc-100">{title}</h2>
            {intro && <p className="mt-1 text-[13px] leading-6 text-zinc-400">{intro}</p>}
          </div>
          <button className="flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-md text-zinc-500 transition-colors hover:bg-[#28243c] hover:text-zinc-200" aria-label="关闭帮助" onClick={onClose}>
            <X size={16} />
          </button>
        </header>
        <div className="flex min-h-0 flex-1">
          <nav className="hidden w-44 shrink-0 flex-col gap-0.5 overflow-y-auto border-r border-[#28243c] p-2 sm:flex" aria-label="帮助目录" data-wheel-scroll>
            {sections.map((section) => (
              <button
                key={section.id}
                className={`cursor-pointer rounded-md px-3 py-2 text-left text-[13px] transition-colors ${active === section.id ? 'bg-[#28243c] text-zinc-100' : 'text-zinc-400 hover:bg-[#1d1a31] hover:text-zinc-200'}`}
                aria-current={active === section.id ? 'true' : undefined}
                onClick={() => jump(section.id)}
                data-testid={`help-nav-${section.id}`}
              >{section.title}</button>
            ))}
          </nav>
          <div ref={scrollRef} className="relative min-h-0 flex-1 overflow-y-auto px-6 py-5 osu-scroll" onScroll={onScroll}>
            {sections.map((section) => (
              <section key={section.id} className="mb-7 last:mb-2" data-help-section={section.id} data-testid={`help-${section.id}`}>
                <h3 className="mb-1.5 flex items-center gap-2 text-[14px] font-semibold text-zinc-100">
                  <span className="h-3.5 w-1 rounded-full bg-[#ff66ab]" />{section.title}
                </h3>
                {section.intro && <p className="mb-2.5 text-[13px] leading-6 text-zinc-400">{section.intro}</p>}
                <dl className="divide-y divide-[#201e31] overflow-hidden rounded-lg border border-[#28243c] bg-[#0f0e1a]">
                  {section.items.map((item) => (
                    <div key={(item.keys ?? [item.term]).join('|')} className="grid gap-x-4 gap-y-1 px-3 py-2.5 sm:grid-cols-[168px_1fr]">
                      <dt className="text-[13px] font-medium text-zinc-200">{item.keys ? <Keys keys={item.keys} /> : item.term}</dt>
                      <dd className="text-[13px] leading-6 text-zinc-400">{item.desc}</dd>
                    </div>
                  ))}
                </dl>
              </section>
            ))}
          </div>
        </div>
        <footer className="flex flex-wrap justify-end gap-2 border-t border-[#28243c] px-5 py-3">
          {onRestart && (
            <button className="mr-auto flex h-9 cursor-pointer items-center gap-1.5 rounded-md border border-[#ff66ab]/40 px-3 text-[13px] text-[#ff9cc8] transition-colors hover:bg-[#ff66ab]/10" onClick={() => { onClose(); onRestart(); }} data-testid="help-restart">
              <RotateCcw size={14} />{restartLabel}
            </button>
          )}
          <button className="h-9 cursor-pointer rounded-md bg-[#ff66ab] px-5 text-[13px] font-medium text-black transition-colors hover:bg-[#ff7fb8]" onClick={onClose} data-testid="help-close">知道了</button>
        </footer>
      </div>
    </div>
  );
}

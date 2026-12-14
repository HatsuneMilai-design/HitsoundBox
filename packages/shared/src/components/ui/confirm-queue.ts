export interface ConfirmDialogOptions {
  signal?: AbortSignal;
  title?: string;
  description: string;
  confirmLabel?: string;
  cancelLabel?: string;
  tone?: 'default' | 'danger';
}

export type AlertDialogOptions = Omit<ConfirmDialogOptions, 'cancelLabel'>;

export interface PromptDialogOptions extends ConfirmDialogOptions {
  defaultValue?: string;
  placeholder?: string;
}

export type QueueEntry = { trigger?: HTMLElement; detach?: () => void } & (
  | {
      id: number;
      kind: 'confirm';
      options: ConfirmDialogOptions;
      resolve: (confirmed: boolean) => void;
    }
  | {
      id: number;
      kind: 'alert';
      options: AlertDialogOptions;
      resolve: () => void;
    }
  | {
      id: number;
      kind: 'prompt';
      options: PromptDialogOptions;
      resolve: (value: string | null) => void;
    });

let nextRequestId = 1;
const queue: QueueEntry[] = [];
const listeners = new Set<() => void>();

function notifyListeners() {
  for (const listener of listeners) listener();
}

function normalizeConfirmOptions(input: string | ConfirmDialogOptions): ConfirmDialogOptions {
  return typeof input === 'string' ? { description: input } : input;
}

/**
 * 统一命令式确认弹窗（替代浏览器原生 window.confirm）。
 * 内部维护串行队列，连续/并发触发不会互相覆盖。
 */
export function confirmDialog(input: string | ConfirmDialogOptions): Promise<boolean> {
  const options = normalizeConfirmOptions(input);
  return new Promise<boolean>((resolve) => {
    enqueue({
      id: nextRequestId++,
      kind: 'confirm',
      options,
      resolve,
    });
  });
}

/**
 * 统一命令式提示弹窗（替代浏览器原生 window.alert）。
 */
export function alertDialog(input: string | AlertDialogOptions): Promise<void> {
  const options = normalizeConfirmOptions(input);
  return new Promise<void>((resolve) => {
    enqueue({
      id: nextRequestId++,
      kind: 'alert',
      options,
      resolve,
    });
  });
}

/**
 * 统一命令式输入弹窗（替代浏览器原生 window.prompt）。
 */
export function promptDialog(input: string | PromptDialogOptions): Promise<string | null> {
  const options = typeof input === 'string' ? { description: input } : input;
  return new Promise<string | null>((resolve) => {
    enqueue({
      id: nextRequestId++,
      kind: 'prompt',
      options,
      resolve,
    });
  });
}

function cancel(entry: QueueEntry) {
  entry.detach?.();
  if (entry.kind === 'confirm') entry.resolve(false);
  else if (entry.kind === 'prompt') entry.resolve(null);
  else entry.resolve();
}

function enqueue(entry: QueueEntry) {
  const { signal } = entry.options;
  if (signal?.aborted) return cancel(entry);
  const active = typeof document === 'undefined' ? null : document.activeElement;
  entry.trigger = queue.length ? queue[0].trigger : active && active instanceof HTMLElement ? active : undefined;
  if (signal) {
    const abort = () => {
      const index = queue.indexOf(entry);
      if (index < 0) return;
      queue.splice(index, 1);
      cancel(entry);
      notifyListeners();
    };
    signal.addEventListener('abort', abort, { once: true });
    entry.detach = () => signal.removeEventListener('abort', abort);
  }
  queue.push(entry);
  notifyListeners();
}

export function cancelAll(): void {
  for (const entry of queue.splice(0)) cancel(entry);
  notifyListeners();
}

export function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (!listeners.size) cancelAll();
  };
}

export const currentRequest = () => queue[0] ?? null;

export function settle(current: QueueEntry, confirmed: boolean, value: string) {
  if (queue[0] !== current) return;
  queue.shift();
  current.detach?.();
  if (current.kind === 'confirm') current.resolve(confirmed);
  else if (current.kind === 'prompt') current.resolve(confirmed ? value : null);
  else current.resolve();
  notifyListeners();
}

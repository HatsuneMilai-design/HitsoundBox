export interface SaveFileTypeFilter {
  description?: string;
  accept: Record<string, string[]>;
}

export interface SaveFileTarget {
  mode: 'picker' | 'download';
  filename: string;
  write(blob: Blob): Promise<void>;
}

interface WritableLike {
  write(data: Blob): Promise<void>;
  close(): Promise<void>;
  abort?: () => Promise<void>;
}

interface FileHandleLike {
  name?: string;
  createWritable(): Promise<WritableLike>;
}

type ShowSaveFilePickerFn = (options?: {
  suggestedName?: string;
  types?: SaveFileTypeFilter[];
}) => Promise<FileHandleLike>;

function triggerBlobDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

function isErrorNamed(error: unknown, ...names: string[]): boolean {
  if (!error || typeof error !== 'object') return false;
  const name = (error as { name?: unknown }).name;
  return typeof name === 'string' && names.includes(name);
}

/**
 * 弹出系统保存路径选择框（优先使用 File System Access API 的 showSaveFilePicker）。
 * 用户取消返回 null；受限环境（SecurityError / NotAllowedError）或不支持的浏览器自动回退为浏览器下载。
 */
export async function pickSaveFileTarget(options: {
  suggestedName: string;
  types?: SaveFileTypeFilter[];
}): Promise<SaveFileTarget | null> {
  const { suggestedName, types } = options;
  const hostWindow = typeof window !== 'undefined' ? (window as Window & { showSaveFilePicker?: ShowSaveFilePickerFn }) : undefined;
  const picker = hostWindow?.showSaveFilePicker;

  if (typeof picker === 'function') {
    try {
      const handle = await picker.call(hostWindow, {
        suggestedName,
        ...(types?.length ? { types } : {}),
      });
      const filename = handle.name?.trim() || suggestedName;
      return {
        mode: 'picker',
        filename,
        async write(blob: Blob): Promise<void> {
          const writable = await handle.createWritable();
          try {
            await writable.write(blob);
            await writable.close();
          } catch (error) {
            await writable.abort?.().catch(() => {});
            throw error;
          }
        },
      };
    } catch (error) {
      if (isErrorNamed(error, 'AbortError')) return null;
      if (!isErrorNamed(error, 'SecurityError', 'NotAllowedError')) throw error;
    }
  }

  return {
    mode: 'download',
    filename: suggestedName,
    async write(blob: Blob): Promise<void> {
      triggerBlobDownload(blob, suggestedName);
    },
  };
}

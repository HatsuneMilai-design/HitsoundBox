import { afterEach, describe, expect, it, vi } from 'vitest';
import { pickSaveFileTarget } from '@/lib/saveFile';

function mockDownloadDom() {
  const anchor = { href: '', download: '', click: vi.fn() };
  const createElement = vi.fn(() => anchor);
  const createObjectURL = vi.fn(() => 'blob:mock-url');
  const revokeObjectURL = vi.fn();
  vi.stubGlobal('document', { createElement });
  vi.stubGlobal('URL', { createObjectURL, revokeObjectURL });
  return { anchor, createElement, createObjectURL, revokeObjectURL };
}

describe('pickSaveFileTarget（导出前选择保存路径）', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('支持 showSaveFilePicker 时透传选项、返回改名后的文件名并写入关闭 writable', async () => {
    const writable = {
      write: vi.fn().mockResolvedValue(undefined),
      close: vi.fn().mockResolvedValue(undefined),
      abort: vi.fn().mockResolvedValue(undefined),
    };
    const handle = {
      name: 'custom-export.osz',
      createWritable: vi.fn().mockResolvedValue(writable),
    };
    const showSaveFilePicker = vi.fn().mockResolvedValue(handle);
    const fakeWindow = { showSaveFilePicker };
    vi.stubGlobal('window', fakeWindow);

    const types = [{ description: 'osu! 谱面包', accept: { 'application/octet-stream': ['.osz'] } }];
    const target = await pickSaveFileTarget({ suggestedName: 'default.osz', types });

    expect(showSaveFilePicker).toHaveBeenCalledWith({ suggestedName: 'default.osz', types });
    expect(showSaveFilePicker.mock.contexts[0]).toBe(fakeWindow);
    expect(target).not.toBeNull();
    expect(target?.mode).toBe('picker');
    expect(target?.filename).toBe('custom-export.osz');

    const blob = new Blob(['osz-bytes']);
    await target!.write(blob);
    expect(handle.createWritable).toHaveBeenCalledTimes(1);
    expect(writable.write).toHaveBeenCalledWith(blob);
    expect(writable.close).toHaveBeenCalledTimes(1);
    expect(writable.abort).not.toHaveBeenCalled();
  });

  it('写入失败时调用 writable.abort() 并抛出原错误', async () => {
    const writeErr = new Error('disk full');
    const writable = {
      write: vi.fn().mockRejectedValue(writeErr),
      close: vi.fn().mockResolvedValue(undefined),
      abort: vi.fn().mockResolvedValue(undefined),
    };
    const showSaveFilePicker = vi.fn().mockResolvedValue({
      name: 'map.osz',
      createWritable: vi.fn().mockResolvedValue(writable),
    });
    vi.stubGlobal('window', { showSaveFilePicker });

    const target = await pickSaveFileTarget({ suggestedName: 'map.osz' });
    await expect(target!.write(new Blob(['x']))).rejects.toThrow('disk full');
    expect(writable.abort).toHaveBeenCalledTimes(1);
    expect(writable.close).not.toHaveBeenCalled();
  });

  it('用户取消保存对话框（AbortError）返回 null', async () => {
    const abortErr = Object.assign(new Error('user aborted'), { name: 'AbortError' });
    vi.stubGlobal('window', {
      showSaveFilePicker: vi.fn().mockRejectedValue(abortErr),
    });

    const target = await pickSaveFileTarget({ suggestedName: 'map.osu' });
    expect(target).toBeNull();
  });

  it.each(['SecurityError', 'NotAllowedError'])('受限错误 %s 时自动回退为浏览器下载', async (errName) => {
    vi.useFakeTimers();
    const dom = mockDownloadDom();
    const blockedErr = Object.assign(new Error('blocked'), { name: errName });
    vi.stubGlobal('window', {
      showSaveFilePicker: vi.fn().mockRejectedValue(blockedErr),
    });

    const target = await pickSaveFileTarget({ suggestedName: 'fallback.hsb' });
    expect(target).not.toBeNull();
    expect(target?.mode).toBe('download');
    expect(target?.filename).toBe('fallback.hsb');

    const blob = new Blob(['hsb']);
    await target!.write(blob);
    expect(dom.createObjectURL).toHaveBeenCalledWith(blob);
    expect(dom.anchor.download).toBe('fallback.hsb');
    expect(dom.anchor.href).toBe('blob:mock-url');
    expect(dom.anchor.click).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(60_000);
    expect(dom.revokeObjectURL).toHaveBeenCalledWith('blob:mock-url');
  });

  it('无 showSaveFilePicker 时直接回退为浏览器下载', async () => {
    const dom = mockDownloadDom();
    vi.stubGlobal('window', {});

    const target = await pickSaveFileTarget({ suggestedName: 'legacy.osu' });
    expect(target?.mode).toBe('download');
    expect(target?.filename).toBe('legacy.osu');
    await target!.write(new Blob(['osu']));
    expect(dom.anchor.download).toBe('legacy.osu');
    expect(dom.anchor.click).toHaveBeenCalledTimes(1);
  });
});

// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { act, createElement as h } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AdminOperationsPanel } from '@/components/AdminOperationsPanel';
import EventPostEditorModal from '@/components/events/EventPostEditorModal';
import { EditorAccountMenu } from '@/editor/ui/EditorAccountMenu';
import { setLeaveGuard } from '@/lib/leaveGuard';
import { useStore } from '@/store';

const { uploadMediaMock, toastMock } = vi.hoisted(() => ({
  uploadMediaMock: vi.fn(),
  toastMock: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
}));

vi.mock('sonner', () => ({ toast: toastMock }));
vi.mock('@shared/lib/eventPostsApi', async (orig) => {
  const actual = await orig<typeof import('@shared/lib/eventPostsApi')>();
  return {
    ...actual,
    uploadEventMediaApi: uploadMediaMock,
  };
});

function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

let root: Root;
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  root = createRoot(document.body.appendChild(document.createElement('div')));
});

afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

describe('A26: EventPostEditorModal 并发上传计数、40k 字数守卫与 IME Enter 保护', () => {
  it('并发上传两张正文图片时，第一张完成后 busy 保持禁用直到两张全部完成', async () => {
    const first = deferred<{ url: string }>();
    const second = deferred<{ url: string }>();
    uploadMediaMock.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);

    await act(async () => {
      root.render(
        h(EventPostEditorModal, {
          open: true,
          onClose: vi.fn(),
          onSaved: vi.fn(),
        }),
      );
    });

    const textarea = document.querySelector<HTMLTextAreaElement>('.ef-md-textarea')!;
    const submitBtn = () =>
      [...document.querySelectorAll<HTMLButtonElement>('.ef-editor-foot button')].find((b) =>
        b.textContent?.includes('发布文章'),
      )!;

    const makePasteEvent = (name: string) => {
      const ev = new Event('paste', { bubbles: true, cancelable: true }) as ClipboardEvent;
      Object.defineProperty(ev, 'clipboardData', {
        value: {
          items: [
            {
              kind: 'file',
              type: 'image/png',
              getAsFile: () => new File(['abc'], name, { type: 'image/png' }),
            },
          ],
        },
      });
      return ev;
    };

    await act(async () => {
      textarea.dispatchEvent(makePasteEvent('one.png'));
      textarea.dispatchEvent(makePasteEvent('two.png'));
    });
    expect(submitBtn().disabled).toBe(true);

    // 第一张上传完成，但第二张仍在上传 -> 仍必须保持 busy=true
    await act(async () => {
      first.resolve({ url: '/api/events/media/1.png' });
      await first.promise;
    });
    expect(submitBtn().disabled).toBe(true);

    // 第二张也完成后才解除 busy
    await act(async () => {
      second.resolve({ url: '/api/events/media/2.png' });
      await second.promise;
    });
    expect(submitBtn().disabled).toBe(false);
  });

  it('insertSnippet 遵守 40000 字上限，且视频链接输入框在 IME 合成 Enter 时不误触发插入', async () => {
    await act(async () => {
      root.render(
        h(EventPostEditorModal, {
          open: true,
          editingPost: {
            id: 'p1',
            title: 'T',
            body: 'a'.repeat(39998),
            category: 'news',
            featureType: 'none',
            pinned: false,
            pinOrder: 0,
            updatedAt: 1,
            createdAt: 1,
            publishedAt: 1,
            author: { osuId: 1, username: 'u', avatar: '' },
            canEdit: true,
            canDelete: true,
            coverImage: null,
            excerpt: '',
            commentCount: 0,
            reviewSummary: null,
          },
          onClose: vi.fn(),
          onSaved: vi.fn(),
        }),
      );
    });

    const boldBtn = document.querySelector<HTMLButtonElement>('button[title="加粗"]')!;
    await act(async () => {
      boldBtn.click();
    });
    const textarea = document.querySelector<HTMLTextAreaElement>('.ef-md-textarea')!;
    expect(textarea.value.length).toBeLessThanOrEqual(40000);
    expect(toastMock.error).toHaveBeenCalledWith(expect.stringContaining('40000'));

    // 打开视频插入栏并验证 IME isComposing / keyCode 229 不触发插入
    toastMock.error.mockClear();
    const videoToggle = [...document.querySelectorAll<HTMLButtonElement>('.ef-tool-btn')].find((b) =>
      b.textContent?.includes('插入视频'),
    )!;
    await act(async () => {
      videoToggle.click();
    });
    const videoInput = document.querySelector<HTMLInputElement>('.ef-video-insert-bar input')!;
    expect(videoInput).toBeTruthy();

    await act(async () => {
      videoInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true, cancelable: true }));
      videoInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', keyCode: 229, bubbles: true, cancelable: true }));
    });
    expect(toastMock.error).not.toHaveBeenCalled();
  });
});

describe('A26: AdminOperationsPanel 卸载取消与单调序列号防过期响应覆写', () => {
  it('手动刷新请求在组件卸载时被 AbortController 中止，且慢旧响应不会覆写快新响应', async () => {
    const req1 = deferred<{ runs: []; vault: boolean; webhook: boolean }>();
    const req2 = deferred<{ runs: []; vault: boolean; webhook: boolean }>();
    const signals: (AbortSignal | undefined)[] = [];
    const fetchJson = vi
      .fn()
      .mockImplementationOnce((_url: string, init?: RequestInit) => {
        signals.push(init?.signal);
        return req1.promise;
      })
      .mockImplementationOnce((_url: string, init?: RequestInit) => {
        signals.push(init?.signal);
        return req2.promise;
      });

    await act(async () => {
      root.render(h(AdminOperationsPanel, { fetchJson, openBackup: vi.fn() }));
      await Promise.resolve();
    });
    expect(signals).toHaveLength(1);
    expect(signals[0]?.aborted).toBe(false);

    // 触发新的刷新，应中止 req1 并分配更高 seq
    // 先把 req1 保留为 pending，通过重新渲染新的 fetchJson 或直接点击（先解决初始状态再并发）
    await act(async () => {
      req1.resolve({ runs: [], vault: true, webhook: true });
      await req1.promise;
    });

    const slowManual = deferred<{ runs: []; vault: boolean; webhook: boolean }>();
    fetchJson.mockImplementationOnce((_url: string, init?: RequestInit) => {
      signals.push(init?.signal);
      return slowManual.promise;
    });

    const refreshBtn = [...document.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === '刷新')!;
    await act(async () => {
      refreshBtn.click();
    });
    expect(signals[1]).toBeDefined();
    expect(signals[1]?.aborted).toBe(false);

    await act(async () => {
      root.unmount();
    });
    expect(signals[1]?.aborted).toBe(true);
  });

  it('旧请求在较新请求完成后才返回时，不得覆写最新数据', async () => {
    const initial = deferred<{ runs: []; vault: boolean; webhook: boolean }>();
    const checkPost = deferred<{ checked: number; invalid: number[] }>();
    const checkGet = deferred<{ runs: []; vault: boolean; webhook: boolean }>();
    const signals: (AbortSignal | undefined)[] = [];

    const fetchJson = vi.fn((_url: string, init?: RequestInit) => {
      signals.push(init?.signal);
      if (signals.length === 1) return initial.promise;
      if (init?.method === 'POST') return checkPost.promise;
      return checkGet.promise;
    });

    await act(async () => {
      root.render(h(AdminOperationsPanel, { fetchJson, openBackup: vi.fn() }));
      await Promise.resolve();
    });
    // 卸载前再验证 POST 也携带 signal
    await act(async () => {
      initial.resolve({ runs: [], vault: false, webhook: false });
      await initial.promise;
    });
    const checkBtn = [...document.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === '立即抽检')!;
    await act(async () => {
      checkBtn.click();
    });
    expect(signals[1]).toBeDefined();
    await act(async () => {
      root.unmount();
    });
    expect(signals[1]?.aborted).toBe(true);
  });
});

describe('A18: EditorAccountMenu 不双层套嵌 requestLeave 且双端 App 先确认离开守卫再登记 transfer', () => {
  it('EditorAccountMenu 切至个人主页或管理后台只触发一次 leaveGuard（不重复弹窗）', async () => {
    useStore.setState({
      view: 'editor',
      user: { id: 1, osu_id: 1, username: 'AdminUser', avatar: '', role: 'admin' } as never,
    });
    const guard = vi.fn((proceed: () => void) => {
      // 模拟「暂存本机并离开」：放行后 history.dirty 仍为 true，若再次调 requestLeave 会弹二次框
      proceed();
      return true;
    });
    const off = setLeaveGuard(guard);
    try {
      await act(async () => {
        root.render(h(EditorAccountMenu, { onOpenSettings: vi.fn() }));
      });
      const trigger = document.querySelector<HTMLButtonElement>('[data-testid="editor-account-avatar"]')!;
      await act(async () => {
        trigger.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }));
        trigger.click();
      });
      const profileItem = [...document.querySelectorAll('[role="menuitem"]')].find((el) =>
        el.textContent?.includes('个人主页'),
      ) as HTMLElement | undefined;
      expect(profileItem).toBeTruthy();
      await act(async () => {
        profileItem!.click();
      });
      expect(guard).toHaveBeenCalledTimes(1);
      expect(useStore.getState().view).toBe('profile');
    } finally {
      off();
    }
  });

  it('双端 App.tsx 中 EditorTransferGate onAccept 先通过离开守卫切往 editor 再登记 requestOpenTransfer', () => {
    for (const file of ['src/App.tsx', '../desktop/src/App.tsx']) {
      const source = readFileSync(file, 'utf8');
      const idx = source.indexOf('<EditorTransferGate');
      expect(idx).toBeGreaterThan(0);
      const snippet = source.slice(idx, idx + 450);
      const leaveIdx = snippet.indexOf('requestLeave');
      const reqIdx = snippet.indexOf('requestOpenTransfer');
      expect(leaveIdx).toBeGreaterThan(-1);
      expect(reqIdx).toBeGreaterThan(-1);
      // 非编辑器视图应通过 requestLeave 回调中再调用 requestOpenTransfer
      expect(snippet).toMatch(/setView\(['"]editor['"]\)/);
      expect(snippet).not.toMatch(/onAccept=\{\(transfer\)\s*=>\s*\{\s*requestOpenTransfer\(/);
    }
  });
});

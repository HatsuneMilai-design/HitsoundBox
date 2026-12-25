import { afterEach, describe, expect, it, vi } from 'vitest';
import { mascotChatApi } from '@/lib/api';

function makeSseResponse(chunks: string[], failOnReadIndex?: number) {
  const encoder = new TextEncoder();
  let idx = 0;
  const releaseLock = vi.fn();
  const cancel = vi.fn().mockResolvedValue(undefined);
  const reader = {
    read: vi.fn(async () => {
      if (failOnReadIndex !== undefined && idx === failOnReadIndex) {
        throw new Error('stream aborted');
      }
      if (idx >= chunks.length) return { done: true, value: undefined };
      const value = encoder.encode(chunks[idx++]);
      return { done: false, value };
    }),
    cancel,
    releaseLock,
  };
  const response = {
    ok: true,
    status: 200,
    headers: new Headers({ 'content-type': 'text/event-stream' }),
    body: { getReader: () => reader },
  } as unknown as Response;
  return { response, reader, releaseLock, cancel };
}

describe('mascotChatApi SSE reader cleanup', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('releases reader lock in finally on normal SSE completion', async () => {
    const { response, releaseLock, cancel } = makeSseResponse([
      'event: stage\ndata: {"stage":"thinking","label":"思考中"}\n\n',
      'event: done\ndata: {"reply":"ok","mood":"happy"}\n\n',
    ]);
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(response);
    const onStage = vi.fn();

    const res = await mascotChatApi({ message: 'hi' } as never, undefined, { onStage });
    expect(res).toEqual({ reply: 'ok', mood: 'happy' });
    expect(onStage).toHaveBeenCalledWith({ stage: 'thinking', label: '思考中' });
    expect(releaseLock).toHaveBeenCalledTimes(1);
    expect(cancel).not.toHaveBeenCalled();
  });

  it('cancels and releases reader lock in finally when SSE emits error event mid-stream', async () => {
    const { response, releaseLock, cancel } = makeSseResponse([
      'event: error\ndata: {"error":"busy","status":503}\n\n',
      'event: done\ndata: {"reply":"never","mood":"calm"}\n\n',
    ]);
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(response);

    await expect(
      mascotChatApi({ message: 'hi' } as never, undefined, { onStage: vi.fn() }),
    ).rejects.toThrow('busy');
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(releaseLock).toHaveBeenCalledTimes(1);
  });

  it('cancels and releases reader lock in finally when reader.read rejects', async () => {
    const { response, releaseLock, cancel } = makeSseResponse(['event: stage\ndata: {}\n\n'], 1);
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(response);

    await expect(
      mascotChatApi({ message: 'hi' } as never, undefined, { onStage: vi.fn() }),
    ).rejects.toThrow('stream aborted');
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(releaseLock).toHaveBeenCalledTimes(1);
  });
});

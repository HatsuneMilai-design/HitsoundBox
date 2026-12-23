// @vitest-environment jsdom
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { CloudHistory } from '@/editor/CloudHistory';
import type { CloudApi } from '@/editor/cloud/cloudApi';

it.each(['Enter', ' '])('only the focused card consumes %j', key => {
  const mount = document.createElement('div');
  const root = createRoot(mount);
  const api = { listSaves: vi.fn(async () => ({ saves: [] })) } as unknown as CloudApi;
  const meta = { title: 'map', artist: '', creator: '', version: '', difficultyCount: 1, fileCount: 1 };
  try {
    flushSync(() => root.render(<CloudHistory api={api} userId={1} busy={false} error={null}
      files={{ saves: [{ id: 's', fileKey: 'f', name: 'map', createdAt: 1, size: 1, meta }], usedBytes: 1, capBytes: 2 }}
      onOpen={vi.fn()} onDelete={vi.fn()} onDeleteFile={vi.fn()} onRefresh={vi.fn()} onLoadMore={vi.fn()} />));
    flushSync(() => mount.querySelector('button')!.click());
    const card = document.querySelector('[data-testid="cloud-history-file"] [role="button"]')!;
    const press = (el: Element) => {
      const event = new window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
      flushSync(() => el.dispatchEvent(event));
      return event.defaultPrevented;
    };
    const buttons = card.querySelectorAll('button');
    expect(buttons).toHaveLength(2);
    for (const button of buttons) expect(press(button)).toBe(false);
    expect(document.querySelector('[data-testid="cloud-history-version-list"]')).toBeNull();
    expect(press(card)).toBe(true);
    expect(document.querySelector('[data-testid="cloud-history-version-list"]')).not.toBeNull();
  } finally {
    root.unmount();
  }
});

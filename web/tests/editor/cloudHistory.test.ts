// @vitest-environment jsdom
import { createElement } from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, vi } from 'vitest';
import type { CloudApi, CloudSaveList } from '@/editor/cloud/cloudApi';
import { CloudHistory } from '@/editor/CloudHistory';

function makeApi(): CloudApi {
  return {
    listSaves: vi.fn(async () => ({ saves: [], usedBytes: 0, capBytes: 100 })),
    getSave: vi.fn(),
    getSaveMeta: vi.fn(async () => null),
    deleteSave: vi.fn(async () => ({ deletedLastVersion: true })),
    deleteFile: vi.fn(async () => ({ deletedCount: 3 })),
    missingBlobs: vi.fn(async () => []),
    putBlob: vi.fn(async () => {}),
    createSave: vi.fn(),
    getBlob: vi.fn(),
  };
}

const sampleFiles: CloudSaveList = {
  usedBytes: 18 * 1048576,
  capBytes: 100 * 1048576,
  saves: [
    {
      id: 'save-latest',
      fileKey: 'map_jumpin',
      name: "JUMPIN' OVER !",
      size: 6 * 1048576,
      createdAt: Date.UTC(2026, 11, 21, 2, 51, 36),
      versionCount: 3,
      meta: {
        title: "JUMPIN' OVER !",
        artist: 'r-906',
        creator: 'Hatsune Miku',
        version: 'Hard',
        difficultyCount: 4,
        fileCount: 5,
      },
    },
  ],
};

describe('CloudHistory delete all versions', () => {
  it('clicks card delete icon without expanding and collapses expanded card only on success', async () => {
    const api = makeApi();
    let resolveDelete!: (ok: boolean) => void;
    const onDeleteFile = vi.fn(() => new Promise<boolean>((r) => { resolveDelete = r; }));

    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    try {
      flushSync(() => root.render(createElement(CloudHistory, {
        api,
        userId: 1,
        files: sampleFiles,
        error: null,
        busy: false,
        onOpen: vi.fn(),
        onDelete: vi.fn(),
        onDeleteFile,
        onRefresh: async () => {},
        onLoadMore: async () => {},
      })));

      const trigger = host.querySelector<HTMLButtonElement>('[data-testid="cloud-history-trigger"]')!;
      flushSync(() => trigger.click());

      const flyout = document.body.querySelector<HTMLElement>('[data-testid="cloud-history-flyout"]')!;
      const delBtn = flyout.querySelector<HTMLButtonElement>('[data-testid="cloud-history-delete-file"]')!;
      expect(delBtn).not.toBeNull();
      expect(delBtn.title).toContain("JUMPIN' OVER !");

      // Clicking delete button stops propagation and does not expand the card
      flushSync(() => delBtn.click());
      expect(onDeleteFile).toHaveBeenCalledWith('map_jumpin', "JUMPIN' OVER !", 3, 'save-latest');
      expect(flyout.querySelector('[data-testid="cloud-history-version-list"]')).toBeNull();
      resolveDelete(false);
      await Promise.resolve();

      // Expand the card, then delete returns false → stays expanded
      const branch = flyout.querySelector<HTMLButtonElement>('[data-testid="cloud-history-versions"]')!;
      flushSync(() => branch.click());
      expect(flyout.querySelector('[data-testid="cloud-history-version-list"]')).not.toBeNull();

      flushSync(() => delBtn.click());
      resolveDelete(false);
      await Promise.resolve();
      await Promise.resolve();
      expect(flyout.querySelector('[data-testid="cloud-history-version-list"]')).not.toBeNull();

      // Delete returns true → collapses expanded card
      flushSync(() => delBtn.click());
      resolveDelete(true);
      await Promise.resolve();
      await Promise.resolve();
      await new Promise((r) => setTimeout(r, 0));
      expect(flyout.querySelector('[data-testid="cloud-history-version-list"]')).toBeNull();
    } finally {
      root.unmount();
      host.remove();
    }
  });
});

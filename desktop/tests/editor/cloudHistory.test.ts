import { createRequire } from 'node:module';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { CloudApi, CloudSaveList } from '@/editor/cloud/cloudApi';
import { CloudHistory } from '@/editor/CloudHistory';

const { JSDOM } = createRequire(new URL('../../../web/package.json', import.meta.url))('jsdom') as {
  JSDOM: new (html: string, opts?: { url?: string }) => {
    window: Window & typeof globalThis;
  };
};

let dom: { window: Window & typeof globalThis };
let prevWindow: unknown;
let prevDocument: unknown;
let prevNavigator: unknown;
let prevHTMLElement: unknown;

beforeAll(() => {
  dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost' });
  prevWindow = (globalThis as Record<string, unknown>).window;
  prevDocument = (globalThis as Record<string, unknown>).document;
  prevNavigator = (globalThis as Record<string, unknown>).navigator;
  prevHTMLElement = (globalThis as Record<string, unknown>).HTMLElement;
  Object.defineProperty(globalThis, 'window', { value: dom.window, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'document', { value: dom.window.document, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'navigator', { value: dom.window.navigator, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLElement', { value: dom.window.HTMLElement, configurable: true, writable: true });
  (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
});

afterAll(async () => {
  await new Promise((r) => setTimeout(r, 10));
  (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = false;
  Object.defineProperty(globalThis, 'window', { value: prevWindow, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'document', { value: prevDocument, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'navigator', { value: prevNavigator, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLElement', { value: prevHTMLElement, configurable: true, writable: true });
  dom.window.close();
});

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
      await act(async () => {
        root.render(createElement(CloudHistory, {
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
        }));
      });

      const trigger = host.querySelector<HTMLButtonElement>('[data-testid="cloud-history-trigger"]')!;
      await act(async () => { trigger.click(); });

      const flyout = document.body.querySelector<HTMLElement>('[data-testid="cloud-history-flyout"]')!;
      const delBtn = flyout.querySelector<HTMLButtonElement>('[data-testid="cloud-history-delete-file"]')!;
      expect(delBtn).not.toBeNull();
      expect(delBtn.title).toContain("JUMPIN' OVER !");

      // Clicking delete button stops propagation and does not expand the card
      await act(async () => { delBtn.click(); });
      expect(onDeleteFile).toHaveBeenCalledWith('map_jumpin', "JUMPIN' OVER !", 3, 'save-latest');
      expect(flyout.querySelector('[data-testid="cloud-history-version-list"]')).toBeNull();
      await act(async () => { resolveDelete(false); });

      // Expand the card, then delete returns false → stays expanded
      const branch = flyout.querySelector<HTMLButtonElement>('[data-testid="cloud-history-versions"]')!;
      await act(async () => { branch.click(); });
      expect(flyout.querySelector('[data-testid="cloud-history-version-list"]')).not.toBeNull();

      await act(async () => { delBtn.click(); });
      await act(async () => { resolveDelete(false); });
      expect(flyout.querySelector('[data-testid="cloud-history-version-list"]')).not.toBeNull();

      // Delete returns true → collapses expanded card
      await act(async () => { delBtn.click(); });
      await act(async () => { resolveDelete(true); });
      expect(flyout.querySelector('[data-testid="cloud-history-version-list"]')).toBeNull();
    } finally {
      await act(async () => { root.unmount(); });
      host.remove();
    }
  });
});

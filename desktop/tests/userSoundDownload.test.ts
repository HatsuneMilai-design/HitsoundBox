import { afterEach, describe, expect, it, vi } from 'vitest';
import { unzipSync } from 'fflate';
import {
  buildLibraryFolderNames,
  buildUserSoundDownloadPlan,
  cancelUserSoundDownload,
  dismissUserSoundDownload,
  getUserSoundDownloadState,
  registerNativeUserSoundDownloader,
  resetUserSoundDownloadForTests,
  retryFailedUserSoundDownload,
  sanitizeDownloadSegment,
  startUserSoundDownload,
} from '@/lib/userSoundDownload';
import { OFFICIAL_STABLE_SOUNDS } from '@/lib/officialStable';
import { useStore } from '@/store';
import type { CommunityLibrary, SoundEntry } from '@/types';

const makeLib = (id: number, name: string, overrides: Partial<CommunityLibrary> = {}): CommunityLibrary => ({
  id,
  owner_id: 10,
  library_name: name,
  cover_image: '',
  tags: '',
  visibility: 'public',
  file_count: 1,
  version: '1.0',
  is_system: 0,
  created_at: '2026-11-28T00:00:00Z',
  ...overrides,
});

const makeSound = (path: string, size = 128, baseUrl?: string): SoundEntry => ({
  name: path.split('/').pop() ?? path,
  path,
  category: path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '',
  format: 'wav',
  size,
  duration: 0.5,
  baseUrl,
});

afterEach(() => {
  resetUserSoundDownloadForTests();
  useStore.setState({ communityFiles: {} });
  vi.restoreAllMocks();
});

describe('userSoundDownload', () => {
  it('sanitizes Windows forbidden characters, trailing dots, and reserved device names', () => {
    expect(sanitizeDownloadSegment('CON')).toBe('_CON');
    expect(sanitizeDownloadSegment('nul.wav')).toBe('_nul.wav');
    expect(sanitizeDownloadSegment('CON .wav')).toBe('_CON .wav');
    expect(sanitizeDownloadSegment('lpt1  .multi.wav')).toBe('_lpt1  .multi.wav');
    expect(sanitizeDownloadSegment('a<b>c:d/e\\f|g?h*i')).toBe('a_b_c_d_e_f_g_h_i');
    expect(sanitizeDownloadSegment('  Player..  ')).toBe('Player');
    expect(sanitizeDownloadSegment('...', 'fallback')).toBe('fallback');
    expect(sanitizeDownloadSegment('测试玩家')).toBe('测试玩家');
  });

  it('disambiguates colliding library folder names case-insensitively', () => {
    const map = buildLibraryFolderNames([
      makeLib(1, 'Hitsounds'),
      makeLib(2, 'hitsounds'),
      makeLib(3, 'Drums'),
    ]);
    expect(map.get(1)).toBe('Hitsounds (#1)');
    expect(map.get(2)).toBe('hitsounds (#2)');
    expect(map.get(3)).toBe('Drums');
  });

  it.each([['ß', 'ss'], ['Café', 'Cafe\u0301']])('folds %s and %s in paths and folder names', (a, b) => {
    const plan = buildUserSoundDownloadPlan(
      { kind: 'user', username: 'Alice', libraries: [makeLib(1, 'kit')] },
      { 1: [makeSound(a + '.wav'), makeSound(b + '.wav')] },
    );
    expect(plan.map(item => item.relativePath)).toEqual([`kit/${a}.wav`, `kit/${b} (2).wav`]);
    const folders = buildLibraryFolderNames([makeLib(1, a), makeLib(2, b)]);
    expect([...folders.values()]).toEqual([a + ' (#1)', b + ' (#2)']);
  });

  it('builds plans for official sounds and multi-library users with path deduplication', () => {
    const officialPlan = buildUserSoundDownloadPlan(
      { kind: 'official', username: '官方音效库' },
      {},
    );
    expect(officialPlan).toHaveLength(OFFICIAL_STABLE_SOUNDS.length);
    expect(officialPlan[0].relativePath).toBe('normal/hitnormal.wav');

    const libs = [makeLib(11, 'PackA'), makeLib(12, 'PackB')];
    const plan = buildUserSoundDownloadPlan(
      { kind: 'user', username: 'Alice', libraries: libs },
      {
        11: [makeSound('Normal/hitnormal.wav', 100), makeSound('Normal/hitnormal.wav', 200)],
        12: [{ ...makeSound('Soft/hitclap.wav', 300), sha256: 'a'.repeat(64) }],
      },
    );
    expect(plan.map((p) => p.relativePath)).toEqual([
      'PackA/Normal/hitnormal.wav',
      'PackA/Normal/hitnormal (2).wav',
      'PackB/Soft/hitclap.wav',
    ]);
    expect(plan[0].url).toBe('/community/11/Normal/hitnormal.wav');
    expect(plan[2].url).toBe('/community/12/Soft/hitclap.wav');
    expect(plan[2].sha256).toBe('a'.repeat(64));
  });

  it('packages web downloads into a valid stored ZIP with transient retry', async () => {
    let attempts = 0;
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/a.wav')) {
        attempts++;
        if (attempts === 1) return new Response(null, { status: 500 });
        return new Response(new Uint8Array([1, 2, 3, 4]));
      }
      return new Response(new Uint8Array([5, 6, 7]));
    });
    vi.stubGlobal('fetch', fetchMock);

    let capturedBlob: Blob | null = null;
    let capturedFilename = '';
    const fakeAnchor = {
      href: '',
      download: '',
      style: { display: '' },
      click: vi.fn(),
      remove: vi.fn(),
    };
    vi.stubGlobal('document', {
      createElement: () => fakeAnchor,
      body: { appendChild: vi.fn() },
    });
    vi.stubGlobal('URL', {
      createObjectURL: (b: Blob) => {
        capturedBlob = b;
        return 'blob:mock';
      },
      revokeObjectURL: vi.fn(),
    });

    const lib = makeLib(21, 'MyPack');
    useStore.setState({
      communityFiles: {
        21: [makeSound('a.wav', 4, '/community/21'), makeSound('sub/b.wav', 3, '/community/21')],
      },
    });

    await startUserSoundDownload({ kind: 'user', username: 'Bob', libraries: [lib] });

    const state = getUserSoundDownloadState();
    expect(state.phase).toBe('done');
    expect(state.downloaded).toBe(2);
    expect(state.failed).toBe(0);
    expect(attempts).toBe(2);
    expect(fakeAnchor.click).toHaveBeenCalledTimes(1);
    capturedFilename = fakeAnchor.download;
    expect(capturedFilename).toBe('Bob-hitsounds.zip');
    expect(capturedBlob).not.toBeNull();

    const zipBytes = new Uint8Array(await capturedBlob!.arrayBuffer());
    const unzipped = unzipSync(zipBytes);
    expect(Object.keys(unzipped).sort()).toEqual(['MyPack/a.wav', 'MyPack/sub/b.wav']);
    expect(Array.from(unzipped['MyPack/a.wav'])).toEqual([1, 2, 3, 4]);
    expect(Array.from(unzipped['MyPack/sub/b.wav'])).toEqual([5, 6, 7]);
  });

  it('delegates to native desktop downloader, tracks progress, and retries failed items', async () => {
    const downloadMock = vi
      .fn()
      .mockImplementationOnce(async ({ onProgress }) => {
        onProgress({
          total: 2,
          completed: 2,
          downloaded: 1,
          skipped: 0,
          failed: 1,
          currentPath: 'Pack/b.wav',
          bytesDownloaded: 100,
        });
        return {
          folderPath: 'C:/App/Hitsound/Carol',
          total: 2,
          downloaded: 1,
          skipped: 0,
          failed: 1,
          cancelled: false,
          failedItems: [{ relativePath: 'Pack/b.wav', error: 'HTTP 502' }],
        };
      })
      .mockImplementationOnce(async () => ({
        folderPath: 'C:/App/Hitsound/Carol',
        total: 1,
        downloaded: 1,
        skipped: 0,
        failed: 0,
        cancelled: false,
        failedItems: [],
      }));

    registerNativeUserSoundDownloader({
      download: downloadMock,
      openFolder: vi.fn(async () => {}),
    });

    const lib = makeLib(31, 'Pack');
    useStore.setState({
      communityFiles: {
        31: [makeSound('a.wav', 100, '/community/31'), makeSound('b.wav', 200, '/community/31')],
      },
    });

    await startUserSoundDownload({ kind: 'user', username: 'Carol', libraries: [lib] });
    expect(getUserSoundDownloadState().phase).toBe('done');
    expect(getUserSoundDownloadState().failedItems).toHaveLength(1);
    expect(getUserSoundDownloadState().folderPath).toBe('C:/App/Hitsound/Carol');

    await retryFailedUserSoundDownload();
    expect(downloadMock).toHaveBeenCalledTimes(2);
    expect(getUserSoundDownloadState().failedItems).toHaveLength(0);

    dismissUserSoundDownload();
    expect(getUserSoundDownloadState().phase).toBe('idle');
  });

  it('supports cancelling an in-flight web download', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn((_url: RequestInfo | URL, init?: RequestInit) => {
        return new Promise((_resolve, reject) => {
          init?.signal?.addEventListener(
            'abort',
            () => reject(new DOMException('Aborted', 'AbortError')),
            { once: true },
          );
        });
      }),
    );

    const lib = makeLib(41, 'SlowPack');
    useStore.setState({
      communityFiles: {
        41: [makeSound('a.wav', 100, '/community/41')],
      },
    });

    const promise = startUserSoundDownload({ kind: 'user', username: 'Dave', libraries: [lib] });
    cancelUserSoundDownload();
    await promise;

    expect(getUserSoundDownloadState().phase).toBe('cancelled');
  });
});

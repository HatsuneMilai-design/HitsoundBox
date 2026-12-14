import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createElement, act } from 'react';
import { createRoot } from 'react-dom/client';
import {
  __dispatchSiteEventsForTests,
  __resetSiteEventsForTests,
  matchesSiteEventScopes,
  startSiteEvents,
  stopSiteEvents,
  subscribeSiteEvents,
  useActivePageRefresh,
  useSiteEvents,
} from '@/lib/siteEvents';
import { useStore } from '@/store';
import type { CommunityLibrary } from '@/types';

describe('siteEvents client helpers', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    __resetSiteEventsForTests();
  });

  afterEach(() => {
    __resetSiteEventsForTests();
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('matchesSiteEventScopes filters by scope and optional libraryId', () => {
    expect(matchesSiteEventScopes([{ scope: 'libraries' }], ['libraries'])).toBe(true);
    expect(matchesSiteEventScopes([{ scope: 'recommendations' }], ['libraries'])).toBe(false);
    expect(matchesSiteEventScopes([{ scope: 'comments', libraryId: '42' }], ['comments'], 42)).toBe(true);
    expect(matchesSiteEventScopes([{ scope: 'comments', libraryId: '42' }], ['comments'], 99)).toBe(false);
    expect(matchesSiteEventScopes([{ scope: 'comments' }], ['comments'], 99)).toBe(true);
  });

  it('startSiteEvents fetches ticket, connects WebSocket, and dispatches invalidate frames', async () => {
    const instances: MockWS[] = [];
    class MockWS {
      static OPEN = 1;
      static CLOSED = 3;
      static CLOSING = 2;
      readyState = 1;
      onopen: (() => void) | null = null;
      onmessage: ((e: { data: string }) => void) | null = null;
      onerror: (() => void) | null = null;
      onclose: (() => void) | null = null;
      sent: string[] = [];
      url: string;
      constructor(url: string) {
        this.url = url;
        instances.push(this);
      }
      send(data: string) {
        this.sent.push(data);
      }
      close() {
        this.readyState = 3;
      }
    }

    if (typeof window === 'undefined') vi.stubGlobal('window', new EventTarget());
    vi.stubGlobal('WebSocket', MockWS as unknown as typeof WebSocket);
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ wsUrl: 'wss://example.test/api/events/ws?token=abc' }),
      }),
    );

    const received: unknown[] = [];
    const unsub = subscribeSiteEvents((events) => received.push(events));

    startSiteEvents({ authKey: 'user-1' });
    startSiteEvents({ authKey: 'user-1' });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(instances).toHaveLength(1);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(instances[0].url).toBe('wss://example.test/api/events/ws?token=abc');
    instances[0].onopen?.();
    instances[0].onmessage?.({ data: 'pong' });
    instances[0].onmessage?.({
      data: JSON.stringify({ type: 'invalidate', ts: 1, events: [{ scope: 'libraries' }] }),
    });

    expect(received).toEqual([[{ scope: 'libraries' }]]);
    // A suspended tab can retain a healthy socket. Duplicate wake notifications share one probe.
    vi.setSystemTime(Date.now()+75_000);
    window.dispatchEvent(new Event('online'));
    window.dispatchEvent(new Event('online'));
    expect(instances[0].sent).toEqual(['ping']);
    instances[0].onmessage?.({data:'pong'});
    expect(instances).toHaveLength(1);
    instances[0].sent.length=0;
    await act(async () => { await vi.advanceTimersByTimeAsync(25_000); });
    expect(instances[0].sent).toEqual(['ping']);
    instances[0].onmessage?.({data:'pong'});
    await act(async () => { await vi.advanceTimersByTimeAsync(25_000); });
    expect(instances).toHaveLength(1);
    await act(async () => { await vi.advanceTimersByTimeAsync(26_500); });
    expect(instances[0].readyState).toBe(MockWS.CLOSED);
    expect(instances).toHaveLength(2);
    unsub();
    stopSiteEvents();
  });

  it('useSiteEvents debounces matching invalidations and useActivePageRefresh flushes dirty on activation', async () => {
    if (typeof document === 'undefined') return;
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    const immediateSpy = vi.fn();
    const activeSpy = vi.fn();

    function TestComp({ active }: { active: boolean }) {
      useSiteEvents(['libraries'], immediateSpy, { debounceMs: 200 });
      useActivePageRefresh({ active, scopes: ['libraries'], onRefresh: activeSpy, debounceMs: 200 });
      return null;
    }

    await act(async () => {
      root.render(createElement(TestComp, { active: false }));
    });

    __dispatchSiteEventsForTests([{ scope: 'libraries' }]);
    __dispatchSiteEventsForTests([{ scope: 'libraries' }]);
    await act(async () => {
      vi.advanceTimersByTime(250);
    });

    expect(immediateSpy).toHaveBeenCalledTimes(1);
    expect(activeSpy).not.toHaveBeenCalled();

    await act(async () => {
      root.render(createElement(TestComp, { active: true }));
      await Promise.resolve();
    });

    expect(activeSpy).toHaveBeenCalledTimes(1);

    await act(async () => {
      root.unmount();
    });
    container.remove();
  });

  it('store silent fetchLibraries preserves ready state and existing data on error', async () => {
    const initialLibs = [
      {
        id: 1,
        owner_id: 1,
        library_name: 'CachedLib',
        tags: '',
        visibility: 'public',
        status: 'approved',
        is_system: 0,
        created_at: '2026-01-01',
      } as unknown as CommunityLibrary,
    ];
    useStore.setState({
      communityLibraries: initialLibs,
      communityLibrariesStatus: 'ready',
      communityLibrariesError: null,
    });

    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('network down')));

    const p = useStore.getState().fetchLibraries('', { force: true, silent: true });
    expect(useStore.getState().communityLibrariesStatus).toBe('ready');
    await p;
    expect(useStore.getState().communityLibrariesStatus).toBe('ready');
    expect(useStore.getState().communityLibraries).toEqual(initialLibs);
  });
});

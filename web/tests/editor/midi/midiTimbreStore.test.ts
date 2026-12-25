import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { InstrumentCatalog } from '@/workshop/instrumentCatalog';

const catalogMock = vi.hoisted(() => ({
  loadInstrumentCatalog: vi.fn<() => Promise<InstrumentCatalog>>(),
}));

vi.mock('@/workshop/instrumentCatalog', () => ({
  loadInstrumentCatalog: () => catalogMock.loadInstrumentCatalog(),
}));

import {
  deleteMidiTimbrePack,
  downloadMidiTimbrePack,
  loadInstalledTimbreSamples,
  releaseMidiTimbreBlobUrls,
} from '@/editor/midi/midiTimbreStore';

class FakeCache {
  readonly store = new Map<string, Response>();

  private norm(req: RequestInfo | URL): string {
    const raw = typeof req === 'string' ? req : req instanceof URL ? req.href : req.url;
    return new URL(raw, 'http://localhost').pathname;
  }

  async put(req: RequestInfo | URL, res: Response): Promise<void> {
    this.store.set(this.norm(req), res.clone());
  }

  async match(req: RequestInfo | URL): Promise<Response | undefined> {
    const hit = this.store.get(this.norm(req));
    return hit ? hit.clone() : undefined;
  }

  async delete(req: RequestInfo | URL): Promise<boolean> {
    return this.store.delete(this.norm(req));
  }

  async keys(): Promise<readonly Request[]> {
    return [...this.store.keys()].map((k) => new Request(`http://localhost${k}`));
  }
}

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', bytes.slice().buffer as ArrayBuffer);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

describe('web midiTimbreStore integrity, cleanup, and Blob URL serialization', () => {
  let fakeCache: FakeCache;
  let originalCaches: unknown;
  let originalFetch: typeof fetch;
  let createdUrls: string[];
  let revokedUrls: string[];
  let createObjectUrlSpy: ReturnType<typeof vi.spyOn>;
  let revokeObjectUrlSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    fakeCache = new FakeCache();
    originalCaches = (globalThis as Record<string, unknown>).caches;
    (globalThis as Record<string, unknown>).caches = {
      open: vi.fn(async () => fakeCache),
    };
    originalFetch = globalThis.fetch;
    createdUrls = [];
    revokedUrls = [];
    let seq = 0;
    createObjectUrlSpy = vi.spyOn(URL, 'createObjectURL').mockImplementation(() => {
      const url = `blob:mock-timbre-${++seq}`;
      createdUrls.push(url);
      return url;
    });
    revokeObjectUrlSpy = vi.spyOn(URL, 'revokeObjectURL').mockImplementation((url: string) => {
      revokedUrls.push(url);
    });
  });

  afterEach(() => {
    (globalThis as Record<string, unknown>).caches = originalCaches;
    globalThis.fetch = originalFetch;
    createObjectUrlSpy.mockRestore();
    revokeObjectUrlSpy.mockRestore();
    catalogMock.loadInstrumentCatalog.mockReset();
  });

  it('rejects SHA-256 mismatch and rolls back all partial cache entries', async () => {
    const goodBytes = new Uint8Array([1, 2, 3, 4]);
    const badBytes = new Uint8Array([9, 9, 9, 9]);
    const goodHash = await sha256Hex(goodBytes);
    const wrongHash = '0'.repeat(64);

    catalogMock.loadInstrumentCatalog.mockResolvedValue({
      version: 1,
      packs: [
        {
          id: 'classical-guitar',
          samples: [
            {
              file: 'e2.wav',
              label: 'E2',
              rootNote: 40,
              category: '尼龙弦拨奏',
              velocity: 64,
              roundRobin: 1,
              bytes: goodBytes.byteLength,
              duration: 1,
              frames: 44100,
              sampleRate: 44100,
              channels: 2,
              bits: 16,
              sha256: goodHash,
            },
            {
              file: 'a2.wav',
              label: 'A2',
              rootNote: 45,
              category: '尼龙弦拨奏',
              velocity: 64,
              roundRobin: 1,
              bytes: badBytes.byteLength,
              duration: 1,
              frames: 44100,
              sampleRate: 44100,
              channels: 2,
              bits: 16,
              sha256: wrongHash,
            },
          ],
          skipped: [],
        },
      ],
    } as unknown as InstrumentCatalog);

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('e2.wav')) return new Response(goodBytes, { status: 200 });
      return new Response(badBytes, { status: 200 });
    }) as unknown as typeof fetch;

    await expect(downloadMidiTimbrePack('acoustic-guitar')).rejects.toThrow(/校验失败/);
    // Zero orphan cache entries left under /__midi_timbre_cache__/acoustic-guitar/
    const remaining = [...fakeCache.store.keys()].filter((k) =>
      k.startsWith('/__midi_timbre_cache__/acoustic-guitar/'),
    );
    expect(remaining).toEqual([]);
    const prefix = '/__midi_timbre_cache__/acoustic-guitar/';
    await fakeCache.put(prefix + 'manifest.json', new Response('old manifest'));
    await fakeCache.put(prefix + 'e2.wav', new Response('old sample'));
    await expect(downloadMidiTimbrePack('acoustic-guitar')).rejects.toThrow(/校验失败/);
    expect(await (await fakeCache.match(prefix + 'manifest.json'))?.text()).toBe('old manifest');
    expect(await (await fakeCache.match(prefix + 'e2.wav'))?.text()).toBe('old sample');

  });

  it('deletes all cached pack files by prefix scan even when manifest.json is missing', async () => {
    await fakeCache.put(
      '/__midi_timbre_cache__/violin/orphan-a4.wav',
      new Response(new Uint8Array([1, 2, 3]), { status: 200 }),
    );
    await fakeCache.put(
      '/__midi_timbre_cache__/acoustic-guitar/keep.wav',
      new Response(new Uint8Array([4, 5, 6]), { status: 200 }),
    );

    const state = await deleteMidiTimbrePack('violin');
    expect(state.installed).toBe(false);
    expect(fakeCache.store.has('/__midi_timbre_cache__/violin/orphan-a4.wav')).toBe(false);
    expect(fakeCache.store.has('/__midi_timbre_cache__/acoustic-guitar/keep.wav')).toBe(true);
  });

  it('coalesces concurrent loadInstalledTimbreSamples calls without leaking or revoking active Blob URLs', async () => {
    const sampleBytes = new Uint8Array([11, 22, 33, 44]);
    const manifest = {
      version: 1,
      id: 'violin',
      name: '小提琴',
      license: 'CC0-1.0',
      samples: [
        {
          key: 'a4',
          file: 'a4.wav',
          rootNote: 69,
          layer: 'soft',
          bytes: sampleBytes.byteLength,
        },
      ],
    };
    await fakeCache.put(
      '/__midi_timbre_cache__/violin/manifest.json',
      new Response(JSON.stringify(manifest), { status: 200 }),
    );
    await fakeCache.put(
      '/__midi_timbre_cache__/violin/a4.wav',
      new Response(sampleBytes, { status: 200 }),
    );

    const [first, second] = await Promise.all([
      loadInstalledTimbreSamples('violin'),
      loadInstalledTimbreSamples('violin'),
    ]);
    expect(first).toHaveLength(1);
    expect(second).toHaveLength(1);
    expect(first[0].url).toBe(second[0].url);
    expect(createdUrls).toHaveLength(1);
    expect(revokedUrls).toEqual([]);

    releaseMidiTimbreBlobUrls();
    expect(revokedUrls).toEqual(createdUrls);
  });

  it('serializes concurrent download and delete writes so a late download cannot resurrect deleted cache', async () => {
    const sampleBytes = new Uint8Array([5, 6, 7, 8]);
    const hash = await sha256Hex(sampleBytes);
    catalogMock.loadInstrumentCatalog.mockResolvedValue({
      version: 1,
      packs: [
        {
          id: 'classical-guitar',
          samples: [
            {
              file: 'e2.wav',
              label: 'E2',
              rootNote: 40,
              category: '尼龙弦拨奏',
              velocity: 64,
              roundRobin: 1,
              bytes: sampleBytes.byteLength,
              duration: 1,
              frames: 44100,
              sampleRate: 44100,
              channels: 2,
              bits: 16,
              sha256: hash,
            },
          ],
          skipped: [],
        },
      ],
    } as unknown as InstrumentCatalog);

    let resolveFetch!: (res: Response) => void;
    globalThis.fetch = vi.fn(
      () => new Promise<Response>((resolve) => { resolveFetch = resolve; }),
    ) as unknown as typeof fetch;

    const dlPromise = downloadMidiTimbrePack('acoustic-guitar');
    // Wait until fetch is initiated
    await vi.waitFor(() => expect(resolveFetch).toBeDefined());

    const delPromise = deleteMidiTimbrePack('acoustic-guitar');
    resolveFetch(new Response(sampleBytes, { status: 200 }));

    await dlPromise.catch(() => {});
    const delState = await delPromise;
    expect(delState.installed).toBe(false);
    const remaining = [...fakeCache.store.keys()].filter((k) =>
      k.startsWith('/__midi_timbre_cache__/acoustic-guitar/'),
    );
    expect(remaining).toEqual([]);
  });
});

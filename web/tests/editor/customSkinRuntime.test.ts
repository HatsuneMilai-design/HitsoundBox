import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_SKIN_CONFIG, type ImportedSkin } from '@/editor/skin/types';

const fake = vi.hoisted(() => ({
  metadata: { duration: .1, sampleRate: 48000, numberOfChannels: 1 },
  decode: vi.fn(), imageCount: 0, failedImages: 0,
}));
vi.mock('@shared/editor/audio/trackPlayer', () => ({ getSharedAudioContext: () => ({ sampleRate: 48000, decodeAudioData: fake.decode }) }));
vi.mock('music-metadata', () => ({ parseBlob: vi.fn(async () => ({ format: fake.metadata })) }));

import { prepareSkinRuntime } from '@/editor/skin/skinRuntime';

function png(width = 1, height = 1): Blob {
  const bytes = new Uint8Array(33), view = new DataView(bytes.buffer);
  view.setUint32(0, 0x89504e47); view.setUint32(4, 0x0d0a1a0a); view.setUint32(8, 13); view.setUint32(12, 0x49484452); view.setUint32(16, width); view.setUint32(20, height);
  return new Blob([bytes], { type: 'image/png' });
}
function skin(files: Record<string, Blob>): ImportedSkin {
  return { id: 'test', name: 'test', author: '', importedAt: 1, config: { ...DEFAULT_SKIN_CONFIG, comboColours: [] }, files, warnings: [] };
}
function buffer(duration = .1) { return { duration, sampleRate: 48000, numberOfChannels: 1, getChannelData: () => new Float32Array(Math.ceil(duration * 48000)) }; }

let counter = 0;
beforeEach(() => {
  counter = 0; fake.metadata = { duration: .1, sampleRate: 48000, numberOfChannels: 1 }; fake.imageCount = 0; fake.failedImages = 0;
  fake.decode.mockReset().mockResolvedValue(buffer());
  vi.spyOn(URL, 'createObjectURL').mockImplementation(() => `blob:test-${++counter}`);
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
  vi.stubGlobal('Image', class {
    naturalWidth = 1; naturalHeight = 1; onload: (() => void) | null = null; onerror: (() => void) | null = null;
    constructor() { fake.imageCount++; }
    set src(_value: string) { queueMicrotask(() => { if (fake.failedImages-- > 0) this.onerror?.(); else this.onload?.(); }); }
    removeAttribute() {}
  });
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe('custom skin runtime', () => {
  it('loads valid images and decoded audio, resolves bank and bankless sounds, then releases all URLs once', async () => {
    const prepared = await prepareSkinRuntime(skin({ 'hitcircle.png': png(), 'normal-hitnormal.wav': new Blob(['sound']), 'spinnerspin.ogg': new Blob(['spin']) }));
    expect(prepared.runtime.renderer.has('hitcircle')).toBe(true);
    expect(prepared.runtime.sampleUrl('normal', 'hitnormal')).toMatch(/^blob:/);
    expect(prepared.runtime.sampleUrl('soft', 'spinnerspin')).toMatch(/^blob:/);
    expect(prepared.runtime.sampleUrl('drum', 'hitnormal')).toBeNull();
    expect(prepared.runtime.decoded.size).toBe(2);
    expect(fake.decode).toHaveBeenCalledTimes(2);
    prepared.runtime.dispose(); prepared.runtime.dispose();
    expect(URL.revokeObjectURL).toHaveBeenCalledTimes(3);
    expect(prepared.runtime.decoded.size).toBe(0);
    expect(prepared.runtime.sampleUrl('normal', 'hitnormal')).toBeNull();
  });

  it('prefers high density artwork and WAV, with fallback if a preferred candidate cannot decode', async () => {
    fake.decode.mockRejectedValueOnce(new Error('bad wav')).mockResolvedValue(buffer());
    const prepared = await prepareSkinRuntime(skin({ 'hitcircle.png': png(), 'hitcircle@2x.png': png(2, 2), 'normal-hitclap.mp3': new Blob(['mp3']), 'normal-hitclap.ogg': new Blob(['ogg']), 'normal-hitclap.wav': new Blob(['wav']) }));
    expect(Object.keys(prepared.skin.files).sort()).toEqual(['hitcircle@2x.png', 'normal-hitclap.ogg']);
    expect(prepared.skin.warnings.join(' ')).toContain('bad wav');
    expect(fake.imageCount).toBe(1);
    prepared.runtime.dispose();
  });

  it('checks image headers before constructing Image, and discards unsupported HUD files', async () => {
    const prepared = await prepareSkinRuntime(skin({ 'hitcircle.png': png(65535, 65535), 'approachcircle.png': png(), 'menu-background.png': png() }));
    expect(fake.imageCount).toBe(1);
    expect(Object.keys(prepared.skin.files)).toEqual(['approachcircle.png']);
    expect(prepared.skin.warnings.join(' ')).toContain('超过限制');
    prepared.runtime.dispose();
  });

  it('rejects long or multichannel metadata before calling the actual audio decoder', async () => {
    fake.metadata.duration = 31;
    await expect(prepareSkinRuntime(skin({ 'normal-hitnormal.wav': new Blob(['sound']) }))).rejects.toThrow('没有可以正常读取');
    expect(fake.decode).not.toHaveBeenCalled();
    fake.metadata.duration = .1; fake.metadata.numberOfChannels = 3;
    await expect(prepareSkinRuntime(skin({ 'normal-hitnormal.wav': new Blob(['sound']) }))).rejects.toThrow('没有可以正常读取');
    expect(fake.decode).not.toHaveBeenCalled();
  });

  it('rechecks decoded duration rather than trusting metadata and keeps a valid image fallback', async () => {
    fake.decode.mockResolvedValue(buffer(31));
    const prepared = await prepareSkinRuntime(skin({ 'hitcircle.png': png(), 'normal-hitnormal.wav': new Blob(['sound']) }));
    expect(Object.keys(prepared.skin.files)).toEqual(['hitcircle.png']);
    expect(prepared.runtime.decoded.size).toBe(0);
    expect(prepared.skin.warnings.join(' ')).toContain('实际解码');
    prepared.runtime.dispose();
  });

  it('rejects a completely broken skin and revokes failed image URLs', async () => {
    fake.failedImages = 1;
    await expect(prepareSkinRuntime(skin({ 'hitcircle.png': png() }))).rejects.toThrow('没有可以正常读取');
    expect(URL.createObjectURL).toHaveBeenCalledTimes(1);
    expect(URL.revokeObjectURL).toHaveBeenCalledTimes(1);
  });
});

it.each(['success', 'reject', 'timeout', 'error'])('waits for image.decode and settles only once on %s', async outcome => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    let finish!: () => void, fail!: () => void;
    const decode = vi.fn(() => new Promise<void>((resolve, reject) => {
      finish = () => outcome === 'reject' ? reject(new Error('decode')) : resolve();
    }));
    vi.stubGlobal('Image', class extends Image {
      decode = decode;
      constructor() { super(); fail = () => this.onerror?.(new Event('error')); }
    });
    const settled = vi.fn();
    const pending = prepareSkinRuntime(skin({ 'hitcircle.png': png() })).then(result => {
      settled(); return result.runtime;
    }, () => { settled(); return null; });
    await vi.advanceTimersByTimeAsync(0);
    expect(decode).toHaveBeenCalledOnce();
    expect(settled).not.toHaveBeenCalled();
    if (outcome === 'timeout') await vi.advanceTimersByTimeAsync(15000);
    if (outcome === 'error') { fail(); await vi.advanceTimersByTimeAsync(0); }
    const failed = outcome === 'timeout' || outcome === 'error';
    if (failed) expect(settled).toHaveBeenCalledOnce();
    finish();
    const runtime = await pending;
    expect(runtime?.renderer.has('hitcircle') ?? false).toBe(!failed);
    runtime?.dispose();
    expect(URL.revokeObjectURL).toHaveBeenCalledOnce();
  } finally { vi.useRealTimers(); }
});

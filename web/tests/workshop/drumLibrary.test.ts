import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { DRUM_SOURCES, drumAttribution, parseSampleOrigin, sampleWavInfo } from '@/workshop/drumSources';
import { readWavMetadata } from '@/workshop/wavMetadata';
import { cleanSamplePatch, readWorkshopInput } from '@/workshop/sampleImport';
import { requestWorkshopEdit, takeWorkshopEdit, clearWorkshopEdit } from '@/workshop/libraryRequest';
import { resetApiSession } from '@/lib/api';
import { useStore } from '@/store';
import { DEFAULT_PATCH, parseRecipe } from '@/workshop/model';
import { encodeWav } from '@/workshop/pcm';

const webRoot = new URL('../../', import.meta.url);

afterEach(() => vi.unstubAllGlobals());
describe('真实鼓组完整导入与来源', () => {
  it('三个来源的作者、许可、原址和本地许可均可追溯，不把CC-BY-SA称为CC0', () => {
    expect(DRUM_SOURCES.map(source => source.id)).toEqual(['black-pearl', 'red-zeppelin', 'gogodze']);
    expect(DRUM_SOURCES.slice(0, 2).every(source => source.license === 'CC-BY-SA-3.0' && source.author.includes('Glen MacArthur'))).toBe(true);
    expect(DRUM_SOURCES[2].license).toBe('CC0-1.0');
    for (const source of DRUM_SOURCES) { expect(source.website).toMatch(/^https:\/\//); expect(existsSync(new URL(`public${source.localLicense}`, webRoot))).toBe(true); }
  });
  it('1957个原始WAV逐个登记、字节与哈希不变，未偷偷加入源ZIP／测试文件', () => {
    const catalog = JSON.parse(readFileSync(new URL('public/samples/drums/catalog.json', webRoot), 'utf8'));
    expect(catalog.packs.map((pack: {samples: unknown[]}) => pack.samples.length)).toEqual([128, 128, 1701]);
    const paths = new Set<string>();
    for (const pack of catalog.packs) for (const sample of pack.samples) {
      const rel = `samples/drums/${pack.id}/${sample.file}`;
      expect(paths.has(rel)).toBe(false); paths.add(rel);
      expect(rel).not.toMatch(/\.\.|\\|\.zip|probe/i);
      const bytes = readFileSync(new URL(`public/${rel}`, webRoot));
      expect(bytes.length).toBe(sample.bytes);
      expect(createHash('sha256').update(bytes).digest('hex')).toBe(sample.sha256);
      const info = readWavMetadata(bytes);
      expect(info.frames).toBe(sample.frames); expect(info.sampleRate).toBe(sample.sampleRate);
    }
    expect(paths.size).toBe(1957);
  }, 30000);
  it('导入音效默认不继承上一合成预设的音高、序列、音量包络或效果器', () => {
    const old = { ...DEFAULT_PATCH, tune: 12, presetBank: 'chip' as const, target: 'normal-hitnormal.wav', loop: true };
    const patch = cleanSamplePatch(old, 'Snare.wav', 1.2);
    expect(patch).toMatchObject({ mode: 'sample', name: 'Snare', root: 60, note: 60, tune: 0, fine: 0, start: 0, end: 1.2, sustain: 1 });
    expect(patch.effects.every(effect => !effect.enabled)).toBe(true);
    expect(patch.target).toBeUndefined(); expect(patch.presetBank).toBeUndefined(); expect(patch.sequence).toBeUndefined(); expect(patch.loop).toBeUndefined();
    expect(parseRecipe(JSON.stringify(patch))).toEqual(patch);
  });
  it('来源只接受已知鼓组及安全相对WAV路径，替换本机文件不继承旧授权', () => {
    const source = { kind: 'drum', packId: 'black-pearl', file: '38-Pearl-14-Snare-5.wav' };
    expect(parseSampleOrigin(source)).toEqual(source);
    for (const bad of [{ ...source, packId: 'unknown' }, { ...source, file: '../../private.wav' }, { ...source, file: 'https://evil.test/a.wav' }, { ...source, file: 'x.js' }]) expect(parseSampleOrigin(bad)).toBeNull();
    expect(drumAttribution(source as ReturnType<typeof parseSampleOrigin>)).toContain('CC-BY-SA-3.0');
    expect(drumAttribution(null)).toBeNull();
  });
  it('处理后WAV随文件携带作者、来源、相同方式共享与修改说明，音频仍能解析', () => {
    const origin = { kind: 'drum' as const, packId: 'black-pearl' as const, file: '38-Pearl-14-Snare-5.wav' };
    const bytes = new Uint8Array(encodeWav([new Float32Array([0, .5, -.5, 0])], 44100, sampleWavInfo(origin)));
    const text = new TextDecoder().decode(bytes);
    for (const value of ['LIST', 'INFO', 'Glen MacArthur', 'CC-BY-SA-3.0', 'Modified', 'bandshed.net']) expect(text).toContain(value);
    expect(readWavMetadata(bytes)).toMatchObject({ frames: 4, channels: 1, sampleRate: 44100, bits: 16 });
    expect(sampleWavInfo({ kind: 'drum', packId: 'gogodze', file: 'front_mic/ks_vl1_rr1.wav' })!.ICOP).toContain('Original sample: CC0-1.0');
    expect(sampleWavInfo({ kind: 'library', key: '/community/1|x.wav', name: 'x.wav' })).toBeUndefined();
  });
  it('库目录失败默认保留旧值，显式错误选项可驱动重试而不破坏原调用方', async () => {
    vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ error: 'controlled offline' }), { status: 503, headers: { 'Content-Type': 'application/json' } }));
    await expect(useStore.getState().fetchLibraries()).resolves.toBeUndefined();
    await expect(useStore.getState().fetchLibraries('', { throwOnError: true })).rejects.toThrow('controlled offline');
  });
  it('首页编辑交接只消费一次，账号会话变更后不沿用旧请求', () => {
    const entry = { name: 'x.wav', path: 'kit/x.wav', category: 'kit', format: 'wav', size: 100, duration: 1, baseUrl: '/community/1' };
    requestWorkshopEdit(entry); expect(takeWorkshopEdit()).toEqual(entry); expect(takeWorkshopEdit()).toBeNull();
    requestWorkshopEdit(entry); resetApiSession(); expect(takeWorkshopEdit()).toBeNull();
    requestWorkshopEdit(entry); clearWorkshopEdit(); expect(takeWorkshopEdit()).toBeNull();
  });
  it('解码途中取消不会返回旧素材；库与鼓组允许30秒，普通文件仍限15秒', async () => {
    const data = encodeWav([new Float32Array([0, .2, -.2, 0])], 44100);
    vi.stubGlobal('window', { location: { href: 'http://localhost/workshop', origin: 'http://localhost' } });
    vi.stubGlobal('fetch', async () => new Response(data, { headers: { 'Content-Type': 'audio/wav' } }));
    let entered!: () => void, release!: () => void;
    const started = new Promise<void>(resolve => { entered = resolve; }), gate = new Promise<void>(resolve => { release = resolve; });
    const context = { decodeAudioData: async () => { entered(); await gate; return { duration: 17.8, numberOfChannels: 1 }; } } as unknown as BaseAudioContext;
    const origin = { kind: 'drum' as const, packId: 'gogodze' as const, file: 'wndw_mic/ho_vl5_rr1.wav' };
    const cancel = new AbortController(), pending = readWorkshopInput(context, { kind: 'drum', name: 'long.wav', origin }, cancel.signal);
    await started; cancel.abort(); release(); await expect(pending).rejects.toThrow();
    await expect(readWorkshopInput(context, { kind: 'drum', name: 'long.wav', origin }, new AbortController().signal)).resolves.toMatchObject({ origin });
    await expect(readWorkshopInput(context, { kind: 'library', entry: { name: 'long.wav', path: 'long.wav', category: '', format: 'wav', size: data.byteLength, duration: 17.8, baseUrl: '/community/1' } }, new AbortController().signal)).resolves.toMatchObject({ origin: { kind: 'library' } });
    await expect(readWorkshopInput(context, { kind: 'library', entry: { name: '14寸军鼓 力度5.wav', path: 'black-pearl/38-Pearl-14-Snare-5.wav', category: '__drums__/黑珍珠/军鼓', format: 'wav', size: data.byteLength, duration: 1, baseUrl: '/samples/drums' } }, new AbortController().signal)).resolves.toMatchObject({ origin: { kind: 'drum', packId: 'black-pearl', file: '38-Pearl-14-Snare-5.wav' } });
    await expect(readWorkshopInput(context, { kind: 'file', file: new File([data], 'long.wav') }, new AbortController().signal)).rejects.toThrow('15');
  });
  it('鼓组已归入站内库选音入口，工坊保留乐器与站内库选项卡及页脚署名', () => {
    const browser = readFileSync(new URL('src/workshop/WorkshopLibrary.tsx', webRoot), 'utf8');
    const footer = readFileSync(new URL('../packages/shared/src/workshop/SampleCredits.tsx', webRoot), 'utf8');
    expect(browser).toContain('SoundLibraryPanel');
    expect(browser).not.toContain('<DrumSampleBrowser');
    expect(footer).toContain('BUILTIN_SOURCES'); expect(footer).toContain('localLicense');
    expect(readFileSync(new URL('src/editor/SoundLibraryPanel.tsx', webRoot), 'utf8')).toContain('onEdit');
    expect(readFileSync(new URL('src/editor/SoundLibraryPanel.tsx', webRoot), 'utf8')).toContain('useBuiltinDrums');
    expect(browser).not.toMatch(/method:\s*['"](?:POST|PUT|DELETE)/);
  });
});

import { afterEach, describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { INSTRUMENT_SOURCES } from '@/workshop/instrumentSources';
import { loadInstrumentCatalog, type InstrumentCatalog } from '@/workshop/instrumentCatalog';
import { DRUM_SOURCES, parseSampleOrigin, drumSampleUrl, sampleWavInfo } from '@/workshop/drumSources';
import { cleanSamplePatch, readWorkshopInput } from '@/workshop/sampleImport';
import { DEFAULT_PATCH, parseRecipe, pitchRatio } from '@/workshop/model';
import { drumProvenance } from '@/workshop/cloudSave';
import { parseWorkspaceDraft } from '@/workshop/storage';
import { parseProjectManifest } from '@/workshop/projectPolicy';
import { PRODUCTION_INSTRUMENT_FILES } from '../../scripts/productionArtifacts.mjs';

const catalog = JSON.parse(readFileSync('public/samples/instruments/catalog.json', 'utf8')) as InstrumentCatalog;
const origin = { kind: 'drum' as const, packId: 'upright-kw' as const, file: 'D#4vL.wav', rootNote: 63 };
afterEach(() => vi.unstubAllGlobals());
describe('四类CC0乐器采样，排除日本乐器', () => {
  it('四套来源和逐包许可明确，原三套鼓组保持不变', () => {
    expect(DRUM_SOURCES.map(s => s.id)).toEqual(['black-pearl', 'red-zeppelin', 'gogodze']);
    expect(INSTRUMENT_SOURCES.map(s => s.id)).toEqual(['upright-kw', 'classical-guitar', 'black-green-guitars', 'vsco-violin']);
    for (const source of INSTRUMENT_SOURCES) {
      expect(source.license).toBe('CC0-1.0'); expect(source.author).not.toBe('');
      expect(existsSync(`public${source.localLicense}`)).toBe(true);
      expect(readFileSync(`public${source.localLicense}`, 'utf8')).toMatch(/CC0|public domain dedication/i);
      expect(existsSync(`public/samples/instruments/${source.id}-readme.txt`)).toBe(true);
    }
    expect(JSON.stringify(catalog.packs.map(p => p.id))).not.toMatch(/koto|shamisen|shakuhachi|taiko|japan/i);
  });
  it('1990个可用原始WAV逐字节登记，音高与30秒／20MiB边界完整', () => {
    expect(catalog.packs.map(p => p.samples.length)).toEqual([66, 48, 1584, 292]);
    const paths = new Set<string>();
    for (const pack of catalog.packs) {
      expect(pack.samples.length).toBe(INSTRUMENT_SOURCES.find(s => s.id === pack.id)!.count);
      for (const sample of pack.samples) {
        const file = `samples/instruments/${pack.id}/${sample.file}`, bytes = readFileSync(`public/${file}`);
        expect(paths.has(file)).toBe(false); paths.add(file);
        expect(bytes.length).toBe(sample.bytes);
        expect(createHash('sha256').update(bytes).digest('hex')).toBe(sample.sha256);
        expect(sample.duration).toBeGreaterThanOrEqual(.005); expect(sample.duration).toBeLessThanOrEqual(30);
        expect(sample.bytes).toBeLessThanOrEqual(20 * 1024 * 1024);
        expect(Number.isInteger(sample.rootNote)).toBe(true); expect(sample.rootNote).toBeGreaterThanOrEqual(0); expect(sample.rootNote).toBeLessThanOrEqual(127);
        expect(PRODUCTION_INSTRUMENT_FILES).toContain(file);
      }
    }
    expect(paths.size).toBe(1990);
  }, 60000);
  it('音高来自SFZ中心键，不从文件名猜错电吉他或弦乐组八度', () => {
    const guitar = catalog.packs.find(p => p.id === 'black-green-guitars')!.samples.find(s => s.file === 'green/ord/twang_e3_p_rr1.wav')!;
    expect(guitar.rootNote).toBe(40);
    const violin = catalog.packs.find(p => p.id === 'vsco-violin')!.samples.find(s => s.file === 'Violin Section/susVib/VlnEns_susVib_A2_v1.wav')!;
    expect(violin.rootNote).toBe(57);
  });
  it('保留旧草稿来源，新来源支持升号文件与音高；拒绝越界路径或坏音高', () => {
    expect(parseSampleOrigin(origin)).toEqual(origin);
    expect(drumSampleUrl(origin)).toBe('/samples/instruments/upright-kw/D%234vL.wav');
    expect(parseSampleOrigin({ kind: 'drum', packId: 'black-pearl', file: 'snare.wav' })).toEqual({ kind: 'drum', packId: 'black-pearl', file: 'snare.wav' });
    for (const value of [{ ...origin, file: '../x.wav' }, { ...origin, file: '/x.wav' }, { ...origin, file: 'a//b.wav' }, { ...origin, packId: 'koto' }, { ...origin, rootNote: 128 }, { ...origin, rootNote: 60.5 }, { ...origin, rootNote: '63' }]) expect(parseSampleOrigin(value)).toBeNull();
  });
  it('载入和重置以原音音高为起点，旧文件／鼓组仍默认C4', () => {
    const patch = cleanSamplePatch(DEFAULT_PATCH, 'D#4vL.wav', 4, origin);
    expect(patch).toMatchObject({ root: 63, note: 63, tune: 0, fine: 0, start: 0, end: 4 });
    expect(pitchRatio(patch.note, patch.root, patch.tune, patch.fine)).toBe(1);
    expect(parseRecipe(JSON.stringify(patch))).toEqual(patch);
    expect(cleanSamplePatch(DEFAULT_PATCH, 'old.wav', 1)).toMatchObject({ root: 60, note: 60 });
  });
  it('读取原音走按需同源地址，独立取消仍生效', async () => {
    const wav = readFileSync('public/samples/instruments/upright-kw/D#4vL.wav');
    vi.stubGlobal('window', { location: { href: 'http://localhost/workshop', origin: 'http://localhost' } });
    const fetcher = vi.fn(async () => new Response(wav, { headers: { 'Content-Type': 'audio/wav' } })); vi.stubGlobal('fetch', fetcher);
    const context = { decodeAudioData: async () => ({ duration: 4, numberOfChannels: 2 }) } as unknown as BaseAudioContext;
    await expect(readWorkshopInput(context, { kind: 'drum', name: 'D#4vL.wav', origin }, new AbortController().signal)).resolves.toMatchObject({ origin });
    expect(String(fetcher.mock.calls[0]?.[0])).toContain('/samples/instruments/upright-kw/D%234vL.wav');
    const cancel = new AbortController(); cancel.abort();
    await expect(readWorkshopInput(context, { kind: 'drum', name: 'x', origin }, cancel.signal)).rejects.toThrow();
  });
  it('同一来源和原音音高经过本机草稿与完整工程往返保留', () => {
    const patch = cleanSamplePatch(DEFAULT_PATCH, 'D#4vL.wav', 4, origin);
    const draft = { version: 2, name: 'test', activeId: 't', tracks: [{ id: 't', patch, note: 63, included: true, sample: { name: 'piano.wav', blob: new Blob(['original']), origin } }] };
    expect(parseWorkspaceDraft(draft).tracks[0].sample!.origin).toEqual(origin);
    const sha = 'a'.repeat(64);
    const project = { kind: 'osl-workshop-project', version: 1, name: 'test', activeId: 't', assets: [{ sha256: sha, size: 8 }], tracks: [{ ...draft.tracks[0], sample: { sha256: sha, name: 'piano.wav', origin } }] };
    expect(parseProjectManifest(project).tracks[0].sample!.origin).toEqual(origin);
  });
  it('WAV和云保存携带真实作者／CC0原素材声明，不伪造osu身份或给成品重新授权', () => {
    for (const source of INSTRUMENT_SOURCES) {
      const value = { ...origin, packId: source.id }, info = sampleWavInfo(value)!;
      expect(info.IART).toBe(source.author); expect(info.ICOP).toContain('Original sample: CC0-1.0'); expect(info.ICMT).toContain(source.website);
      expect(drumProvenance(value)).toMatchObject({ sourceType: 'derived', originalCreator: source.author, sourceUrl: source.website });
      expect(drumProvenance(value)!.originalCreatorId).toBeUndefined();
    }
  });
  it('目录失败可重试，成功前不写缓存；只读取JSON而非整包原音', async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(new Response('offline', { status: 503 })).mockResolvedValueOnce(new Response(JSON.stringify(catalog))); vi.stubGlobal('fetch', fetcher);
    await expect(loadInstrumentCatalog(new AbortController().signal)).rejects.toThrow('503');
    expect((await loadInstrumentCatalog(new AbortController().signal)).packs).toHaveLength(4);
    expect(fetcher.mock.calls.map(args => args[0])).toEqual(['/samples/instruments/catalog.json', '/samples/instruments/catalog.json']);
  });
});

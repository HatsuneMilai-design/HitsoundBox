import { describe, expect, it, vi } from 'vitest';
import { unzipSync } from 'fflate';
import { compatibleWorkshopLibrary, drumProvenance, saveWorkshopSnapshot, validateWorkshopFilename, workshopWavBytes, WorkshopSaveUncertainError, type WorkshopSnapshot } from '@/workshop/cloudSave';
import { encodeWav } from '@/workshop/pcm';
import { readWavMetadata } from '@/workshop/wavMetadata';
import type { CommunityLibrary } from '@/types';

const snapshot = (): WorkshopSnapshot => ({ sourceKind: 'synth', filename: 'finished.wav', wav: new Blob([encodeWav([new Float32Array([.2, -.2, .1])], 44100)]) });
const library = (extra = {}): CommunityLibrary => ({ id: 3, owner_id: 2, library_name: '工坊收藏', cover_image: '', visibility: 'private', tags: '', created_at: '', source_type: 'original', ...extra });
const original = { sourceType: 'original' } as const;
const derived = { sourceType: 'derived', originalCreator: 'sample author', sourceUrl: 'https://example.test/source', licenseInfo: 'CC BY' } as const;
const response = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });

describe('工坊成品的显式云保存', () => {
  it('一个成品ZIP经扫描后创建私人库，PCM字节和文件名保留，不自动公开', async () => {
    const s = snapshot();
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async (url, init) => {
      if (url === '/api/uploads/scan') {
        const archive = (init?.body as FormData).get('file') as File;
        const files = unzipSync(new Uint8Array(await archive.arrayBuffer()));
        expect(Object.keys(files)).toEqual(['finished.wav']);
        expect(files['finished.wav']).toEqual(new Uint8Array(await s.wav.arrayBuffer()));
        return response({ uploadId: 'owned-scan' });
      }
      expect(url).toBe('/api/libraries');
      expect(JSON.parse(init?.body as string)).toEqual({ uploadId: 'owned-scan', name: '新库', tags: '音效工坊', visibility: 'private', sourceType: 'original' });
      return response({ library: library() });
    });
    const result = await saveWorkshopSnapshot(s, original, { kind: 'new', name: '新库' }, { signal: new AbortController().signal, assertCurrent() {}, fetcher });
    expect(result.pending).toBe(false); expect(fetcher).toHaveBeenCalledTimes(2);
  });
  it('现有库只发送append单成品请求，不下载整库或指定替换清单', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(response({ uploadId: 'scan' })).mockResolvedValueOnce(response({ library: library(), pending: true }));
    const result = await saveWorkshopSnapshot(snapshot(), derived, { kind: 'existing', libraryId: 3 }, { signal: new AbortController().signal, assertCurrent() {}, fetcher });
    expect(fetcher.mock.calls[1][0]).toBe('/api/libraries/3/versions');
    expect(JSON.parse(fetcher.mock.calls[1][1]!.body as string)).toEqual({ uploadId: 'scan', append: true, ...derived });
    expect(result.pending).toBe(true);
  });
  it('扫描期间账号变化不能提交，不能借新账号清理旧暂存', async () => {
    let live = true;
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => { live = false; return response({ uploadId: 'old-account' }); });
    await expect(saveWorkshopSnapshot(snapshot(), original, { kind: 'new', name: 'n' }, { signal: new AbortController().signal, assertCurrent() { if (!live) throw new Error('账号已变化'); }, fetcher })).rejects.toThrow('账号已变化');
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it('明确HTTP失败保留本机音频并回收扫描暂存，可以改名后重试', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(response({ uploadId: 'scan' })).mockResolvedValueOnce(response({ error: '同名文件' }, 409)).mockResolvedValueOnce(response({ ok: true }));
    const s = snapshot(), before = await s.wav.arrayBuffer();
    await expect(saveWorkshopSnapshot(s, original, { kind: 'existing', libraryId: 3 }, { signal: new AbortController().signal, assertCurrent() {}, fetcher })).rejects.toThrow('同名文件');
    expect(fetcher.mock.calls[2][0]).toBe('/api/uploads/scan'); expect(fetcher.mock.calls[2][1]?.method).toBe('DELETE');
    expect(await s.wav.arrayBuffer()).toEqual(before);
  });
  it('提交连接中断明确标记结果未确认，不自动重试或删除可能已消费的扫描', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(response({ uploadId: 'scan' })).mockRejectedValueOnce(new Error('offline'));
    await expect(saveWorkshopSnapshot(snapshot(), original, { kind: 'new', name: 'n' }, { signal: new AbortController().signal, assertCurrent() {}, fetcher })).rejects.toBeInstanceOf(WorkshopSaveUncertainError);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
  it.each(['broken-json', 'null', '{"ok":true}', '{"library":{"id":3}}'])('HTTP成功但响应%s不完整按结果未确认处理，避免重试重复建库', async body => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(response({ uploadId: 'scan' })).mockResolvedValueOnce(new Response(body, { status: 200 }));
    await expect(saveWorkshopSnapshot(snapshot(), original, { kind: 'new', name: 'n' }, { signal: new AbortController().signal, assertCurrent() {}, fetcher })).rejects.toBeInstanceOf(WorkshopSaveUncertainError);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
  it('未知素材不自动宣称原创；来源和许可随WAV存储且PCM不重编码', async () => {
    const s = snapshot(), before = new Uint8Array(await s.wav.arrayBuffer());
    const result = await workshopWavBytes({ ...s, sourceKind: 'file' }, derived);
    expect(result.subarray(44, before.length)).toEqual(before.subarray(44));
    expect(new TextDecoder().decode(result)).toContain('sample author');
    expect(new TextDecoder().decode(result)).toContain('CC BY');
    expect(new TextDecoder().decode(result)).toContain('Modified with');
    expect(readWavMetadata(result).frames).toBe(3);
  });
  it('鼓组声明采用真实作者和原素材许可，不虚构osu账号或把后续创作全部授权CC0', () => {
    expect(drumProvenance({ kind: 'drum', packId: 'gogodze', file: 'a.wav' })).toEqual(expect.objectContaining({ sourceType: 'derived', originalCreator: expect.stringContaining('Karoryfer'), licenseInfo: expect.stringContaining('原素材 CC0') }));
    expect(drumProvenance({ kind: 'drum', packId: 'black-pearl', file: 'a.wav' })?.originalCreatorId).toBeUndefined();
  });
  it('可选库需匹配来源且不含官方库，不把加工素材添加到标为原创的库', () => {
    expect(compatibleWorkshopLibrary(library(), derived)).toBe(false);
    expect(compatibleWorkshopLibrary(library({ source_type: 'reupload', original_creator: derived.originalCreator, source_url: derived.sourceUrl, license_info: derived.licenseInfo }), derived)).toBe(true);
    expect(compatibleWorkshopLibrary(library({ is_system: 1 }), original)).toBe(false);
    expect(() => validateWorkshopFilename('../oops.wav')).toThrow('文件名');
    expect(validateWorkshopFilename('snare')).toBe('snare.wav');
  });
});

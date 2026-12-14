import { installDigestStream } from './workerDigestStream';
import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import {
  createSharedSoundBucket, ensureSharedSoundContent, isSharedSoundAudioKey,
  migrateSharedSoundObject, readSharedSoundRefMetadata, sha256, soundContentKey, SHARED_SOUND_STREAM_THRESHOLD,
} from '../../cloud/src/sharedSoundStorage';

interface Stored { bytes: Uint8Array; metadata: Record<string, string>; http: R2HTTPMetadata; etag: string; uploaded: Date; version: string; sha256?: string }
function fixture() {
  const objects = new Map<string, Stored>();
  let sequence = 0;
  let beforePut: ((key: string, options?: R2PutOptions) => void) | undefined;
  function seed(key: string, bytes: Uint8Array, options?: R2PutOptions) {
    const http = options?.httpMetadata instanceof Headers
      ? { contentType: options.httpMetadata.get('content-type') ?? undefined }
      : { ...options?.httpMetadata };
    const stored = { bytes, metadata: { ...options?.customMetadata }, http,
      etag: createHash('md5').update(bytes).digest('hex'), uploaded: new Date(Date.UTC(2026, 10, 6, 0, 0, sequence++)), version: String(sequence),
      ...(typeof options?.sha256 === 'string' ? { sha256: options.sha256 } : {}) };
    objects.set(key, stored);
    return stored;
  }
  function metadata(key: string, item: Stored): R2Object {
    const digest = createHash('md5').update(item.bytes).digest();
    const sha = item.sha256 ? Uint8Array.from(Buffer.from(item.sha256, 'hex')).buffer : undefined;
    return { key, version: item.version, size: item.bytes.byteLength, etag: item.etag, httpEtag: `"${item.etag}"`, uploaded: item.uploaded,
      checksums: { md5: digest.buffer.slice(digest.byteOffset, digest.byteOffset + digest.byteLength), ...(sha ? { sha256: sha } : {}),
        toJSON: () => ({ md5: item.etag, ...(item.sha256 ? { sha256: item.sha256 } : {}) }) },
      customMetadata: { ...item.metadata }, httpMetadata: { ...item.http }, storageClass: 'Standard',
      writeHttpMetadata(headers: Headers) { if (item.http.contentType) headers.set('content-type', item.http.contentType); if (item.http.cacheControl) headers.set('cache-control', item.http.cacheControl); },
    };
  }
  const raw = {
    head: vi.fn(async (key: string) => { const item = objects.get(key); return item ? metadata(key, item) : null; }),
    get: vi.fn(async (key: string, options?: R2GetOptions) => {
      const item = objects.get(key); if (!item) return null;
      const base = metadata(key, item);
      const condition = options?.onlyIf as R2Conditional | undefined;
      if (condition?.etagMatches && condition.etagMatches !== item.etag) return base;
      let bytes = item.bytes;
      let range = options?.range;
      if (range instanceof Headers) {
        const match = /^bytes=(\d*)-(\d*)$/.exec(range.get('range') ?? '');
        range = match ? (match[1] ? { offset: Number(match[1]), ...(match[2] ? { length: Number(match[2]) - Number(match[1]) + 1 } : {}) } : { suffix: Number(match[2]) }) : undefined;
      }
      if (range) {
        const offset = 'suffix' in range ? Math.max(0, bytes.byteLength - range.suffix) : range.offset ?? 0;
        const length = 'suffix' in range ? bytes.byteLength - offset : range.length ?? bytes.byteLength - offset;
        bytes = bytes.slice(offset, offset + length);
        Object.assign(base, { range: { offset, length: bytes.byteLength } });
      }
      const response = new Response(bytes);
      return Object.defineProperties(Object.assign(base, {
        body: response.body!, arrayBuffer: () => response.arrayBuffer(), bytes: async () => new Uint8Array(await response.arrayBuffer()),
        text: () => response.text(), json: <T>() => response.json() as Promise<T>, blob: () => response.blob(),
      }), { bodyUsed: { get: () => response.bodyUsed, enumerable: true } }) as R2ObjectBody;
    }),
    put: vi.fn(async (key: string, value: BodyInit | null, options?: R2PutOptions) => {
      beforePut?.(key, options);
      const old = objects.get(key), condition = options?.onlyIf as R2Conditional | undefined;
      if (condition?.etagMatches && condition.etagMatches !== old?.etag) return null;
      if (condition?.etagDoesNotMatch === '*' && old) return null;
      const bytes = new Uint8Array(await new Response(value).arrayBuffer());
      if (options?.sha256 && options.sha256 !== createHash('sha256').update(bytes).digest('hex')) throw new Error('fixture checksum mismatch');
      return metadata(key, seed(key, bytes, options));
    }),
    delete: vi.fn(async (keys: string | string[]) => { for (const key of typeof keys === 'string' ? [keys] : keys) objects.delete(key); }),
    list: vi.fn(async (options?: R2ListOptions) => {
      const keys = [...objects.keys()].sort().filter(key => key.startsWith(options?.prefix ?? '') && (!options?.startAfter || key > options.startAfter));
      const offset = Number(options?.cursor ?? 0), limit = options?.limit ?? 1000;
      const page = keys.slice(offset, offset + limit), truncated = offset + limit < keys.length;
      return { objects: page.map(key => {
        const result = metadata(key, objects.get(key)!);
        if (!options?.include?.includes('customMetadata')) Reflect.deleteProperty(result, 'customMetadata');
        if (!options?.include?.includes('httpMetadata')) Reflect.deleteProperty(result, 'httpMetadata');
        return result;
      }), truncated, ...(truncated ? { cursor: String(offset + limit) } : {}), delimitedPrefixes: [] } as R2Objects;
    }),
    createMultipartUpload: vi.fn(async () => ({ uploadId: 'archive', key: 'tmp/source.zip' })),
    resumeMultipartUpload: vi.fn(() => ({ uploadId: 'archive', key: 'tmp/source.zip' })),
  };
  return { raw: raw as unknown as R2Bucket, calls: raw, objects, seed, setBeforePut(callback: typeof beforePut) { beforePut = callback; } };
}

const audio = new Uint8Array([82, 73, 70, 70, 1, 2, 3, 4, 5]);
describe('共享音效内容与逻辑路径', () => {
  it('不同库、文件名及快照只保存一份原始字节，逻辑路径独立且服务器重算 SHA', async () => {
    const f = fixture(), stored = vi.fn(async () => {});
    const bucket = createSharedSoundBucket({ SOUNDS: f.raw }, { onStored: stored });
    await bucket.put('community/1/kick.wav', audio);
    await bucket.put('community/2/renamed.wav', audio, { customMetadata: { 'osl-sha256': 'forged' } });
    const digest = await sha256(audio), key = soundContentKey(digest);
    expect(f.objects.get(key)?.bytes).toEqual(audio);
    expect(f.calls.put.mock.calls.filter(([path]) => path === key)).toHaveLength(1);
    expect([...f.objects]).toHaveLength(3);
    expect(readSharedSoundRefMetadata(f.objects.get('community/2/renamed.wav')?.metadata)).toEqual({ sha256: digest, size: audio.length });
    expect(new Uint8Array(await (await bucket.get('community/2/renamed.wav'))!.arrayBuffer())).toEqual(audio);
    expect(stored).toHaveBeenCalledWith('community/1/kick.wav', digest, audio.length);
  });

  it('同一内容并发写入只创建一个 canonical 对象，创建使用 onlyIf 防跨实例覆盖', async () => {
    const f = fixture(), bucket = createSharedSoundBucket({ SOUNDS: f.raw });
    await Promise.all(Array.from({ length: 8 }, (_, i) => bucket.put(`community/${i}/same.ogg`, audio)));
    const canonical = f.calls.put.mock.calls.filter(([key]) => key.startsWith('shared-sounds/'));
    expect(canonical).toHaveLength(1);
    expect(canonical[0][2]?.onlyIf).toEqual({ etagDoesNotMatch: '*' });
  });

  it('canonical 创建竞态由另一个实例先完成时复用成功且不覆盖', async () => {
    const f = fixture();
    f.setBeforePut(key => { if (key.startsWith('shared-sounds/')) f.seed(key, audio); });
    await expect(createSharedSoundBucket({ SOUNDS: f.raw }).put('sounds/a.wav', audio)).resolves.toMatchObject({ size: audio.length });
    expect([...f.objects.keys()]).toHaveLength(2);
  });

  it('同文件名不同内容获得不同 SHA，同逻辑key替换不改其他引用', async () => {
    const f = fixture(), bucket = createSharedSoundBucket({ SOUNDS: f.raw });
    await bucket.put('community/1/a.wav', audio);
    await bucket.put('community/2/a.wav', audio);
    const replacement = new Uint8Array([9, 8, 7]);
    await bucket.put('community/1/a.wav', replacement);
    expect(new Uint8Array(await (await bucket.get('community/1/a.wav'))!.arrayBuffer())).toEqual(replacement);
    expect(new Uint8Array(await (await bucket.get('community/2/a.wav'))!.arrayBuffer())).toEqual(audio);
    expect([...f.objects.keys()].filter(key => key.startsWith('shared-sounds/'))).toHaveLength(2);
  });

  it('保留真实size、音频ETag、独立上传时间、HTTP/custom metadata及body消费状态', async () => {
    const f = fixture(), bucket = createSharedSoundBucket({ SOUNDS: f.raw });
    const put = await bucket.put('extra/a.wav', audio, { httpMetadata: { contentType: 'audio/wav', cacheControl: 'max-age=60' }, customMetadata: { source: 'original' } });
    const result = (await bucket.get('extra/a.wav'))!;
    const head = (await bucket.head('extra/a.wav'))!;
    expect('body' in put).toBe(false);
    expect(result.etag).toBe(createHash('md5').update(audio).digest('hex'));
    expect(result.size).toBe(audio.length);
    expect(result.uploaded).toEqual(f.objects.get('extra/a.wav')?.uploaded);
    expect(head).toMatchObject({ etag: result.etag, size: audio.length, customMetadata: { source: 'original' } });
    const headers = new Headers(); result.writeHttpMetadata(headers);
    expect(headers.get('content-type')).toBe('audio/wav');
    expect(headers.get('cache-control')).toBe('max-age=60');
    expect(result.bodyUsed).toBe(false);
    const blob = await result.blob();
    expect(blob.type).toBe('audio/wav');
    expect(result.bodyUsed).toBe(true);
    await expect(result.arrayBuffer()).rejects.toThrow();
  });

  it('按真实音频范围读取，Range header透传至canonical，响应size仍为完整大小', async () => {
    const f = fixture(), bucket = createSharedSoundBucket({ SOUNDS: f.raw });
    await bucket.put('tmp/upload/one.mp3', audio);
    const ranged = (await bucket.get('tmp/upload/one.mp3', { range: { offset: 4, length: 3 } }))!;
    expect(await ranged.bytes()).toEqual(audio.slice(4, 7));
    expect(ranged.size).toBe(audio.length);
    expect(ranged.range).toEqual({ offset: 4, length: 3 });
    const suffix = (await bucket.get('tmp/upload/one.mp3', { range: new Headers({ range: 'bytes=-2' }) }))!;
    expect(await suffix.bytes()).toEqual(audio.slice(-2));
  });

  it('条件GET比较音频ETag和逻辑上传时间，失败返回metadata无body', async () => {
    const f = fixture(), bucket = createSharedSoundBucket({ SOUNDS: f.raw });
    await bucket.put('sounds/a.wav', audio);
    const head = (await bucket.head('sounds/a.wav'))!;
    const cached = await bucket.get('sounds/a.wav', { onlyIf: new Headers({ 'if-none-match': head.httpEtag }) });
    expect(cached).toMatchObject({ size: audio.length, etag: head.etag });
    expect('body' in cached!).toBe(false);
    const matched = await bucket.get('sounds/a.wav', { onlyIf: { etagMatches: head.etag } });
    expect('body' in matched!).toBe(true);
    const tooOld = await bucket.get('sounds/a.wav', { onlyIf: { uploadedBefore: new Date(0) } });
    expect('body' in tooOld!).toBe(false);
    const newlyUploaded = await bucket.get('sounds/a.wav', { onlyIf: { uploadedAfter: new Date(head.uploaded.getTime() - 1) } });
    expect('body' in newlyUploaded!).toBe(true);
    // Matching entity tag takes precedence over a contradictory date condition.
    const prioritized = await bucket.get('sounds/a.wav', { onlyIf: new Headers({ 'if-match': head.httpEtag, 'if-unmodified-since': new Date(0).toUTCString() }) });
    expect('body' in prioritized!).toBe(true);
  });

  it('list统一显示逻辑size/ETag并追加metadata，同时保留cursor、limit与其它选项', async () => {
    const f = fixture(), bucket = createSharedSoundBucket({ SOUNDS: f.raw });
    await bucket.put('community/1/a.wav', audio);
    await bucket.put('community/1/b.wav', new Uint8Array([2, 3]));
    const first = await bucket.list({ prefix: 'community/1/', limit: 1, include: ['httpMetadata'], startAfter: '' });
    expect(first.objects[0].size).toBe(audio.length);
    expect(first.objects[0].etag).toBe((await bucket.head(first.objects[0].key))!.etag);
    expect(first.truncated).toBe(true);
    expect(f.calls.list).toHaveBeenLastCalledWith({ prefix: 'community/1/', limit: 1, include: ['httpMetadata', 'customMetadata'], startAfter: '' });
    const next = await bucket.list({ prefix: 'community/1/', limit: 1, cursor: first.truncated ? first.cursor : undefined });
    expect(next.objects[0].key).toBe('community/1/b.wav');
    expect(next.objects[0].size).toBe(2);
    expect(next.truncated).toBe(false);
    expect((await bucket.list()).objects.every(o => !o.key.startsWith('shared-sounds/'))).toBe(true);
  });

  it('删除和清理只删逻辑key，其他库及历史引用继续可读，内部prefix不能直接删或写', async () => {
    const f = fixture(), deleted = vi.fn(async () => {}), bucket = createSharedSoundBucket({ SOUNDS: f.raw }, { onDeleted: deleted });
    await bucket.put('community/1/a.wav', audio);
    await bucket.put('community/1/versions/1.0/a.wav', audio);
    await bucket.put('community/2/a.wav', audio);
    await bucket.delete('community/1/a.wav');
    expect(deleted).toHaveBeenCalledWith(['community/1/a.wav']);
    expect(await bucket.get('community/1/a.wav')).toBeNull();
    expect(await (await bucket.get('community/2/a.wav'))!.bytes()).toEqual(audio);
    expect(await (await bucket.get('community/1/versions/1.0/a.wav'))!.bytes()).toEqual(audio);
    const contentKey = soundContentKey(await sha256(audio));
    await expect(bucket.delete(['community/2/a.wav', contentKey])).rejects.toMatchObject({ status: 403 });
    expect(await bucket.head('community/2/a.wav')).not.toBeNull();
    await expect(bucket.put(contentKey, audio)).rejects.toMatchObject({ status: 403 });
    expect(await bucket.head(contentKey)).toBeNull();
    expect(await bucket.get(contentKey)).toBeNull();
    expect((await bucket.list({ prefix: 'shared-sounds/' })).objects).toEqual([]);
    expect(f.objects.has(contentKey)).toBe(true);
  });

  it('旧未迁移音频、JSON、压缩包、editor/workshop blobs保持原始操作', async () => {
    const f = fixture(), bucket = createSharedSoundBucket({ SOUNDS: f.raw });
    f.seed('sounds/legacy.wav', audio);
    expect(await (await bucket.get('sounds/legacy.wav'))!.bytes()).toEqual(audio);
    expect(f.calls.head).not.toHaveBeenCalled();
    expect(f.calls.get).toHaveBeenCalledOnce();
    for (const key of ['data/audio.json', 'tmp/upload.zip', 'editor/1/fake.wav', 'workshop/blobs/fake.wav']) {
      await bucket.put(key, audio);
      expect(f.objects.get(key)?.bytes).toEqual(audio);
      expect(readSharedSoundRefMetadata(f.objects.get(key)?.metadata)).toBeNull();
    }
    await bucket.createMultipartUpload('tmp/upload.zip');
    bucket.resumeMultipartUpload('tmp/upload.zip', 'archive');
    expect(f.calls.createMultipartUpload).toHaveBeenCalledOnce();
    expect(f.calls.resumeMultipartUpload).toHaveBeenCalledOnce();
    await expect(bucket.createMultipartUpload('community/1/a.wav')).rejects.toThrow();
    expect(() => bucket.resumeMultipartUpload('community/1/a.wav', 'x')).toThrow();
  });

  it('直接复制已验证的get.body只新建指针，无再次写入完整bytes或递归包装', async () => {
    const f = fixture(), bucket = createSharedSoundBucket({ SOUNDS: f.raw });
    await bucket.put('community/1/revisions/source/a.wav', audio);
    const source = (await bucket.get('community/1/revisions/source/a.wav'))!;
    await bucket.put('community/1/a.wav', source.body);
    expect(source.bodyUsed).toBe(true);
    expect(f.calls.put.mock.calls.filter(([key]) => key.startsWith('shared-sounds/'))).toHaveLength(1);
    expect(createSharedSoundBucket({ SOUNDS: bucket })).toBe(bucket);
    expect(await (await bucket.get('community/1/a.wav'))!.bytes()).toEqual(audio);
  });

  it('扫描和取消仅创建/删除raw tmp文件，重复取消不产生任何canonical孤儿', async () => {
    const f = fixture(), bucket = createSharedSoundBucket({ SOUNDS: f.raw }), stored = vi.fn(async () => {});
    const observed = createSharedSoundBucket({ SOUNDS: f.raw }, { onStored: stored });
    for (let i = 0; i < 4; i++) {
      const value = new Uint8Array([i, 3, 2, 1]);
      await observed.put(`tmp/canceled-${i}/audio.wav`, value, { sha256: await sha256(value) });
      expect(f.objects.get(`tmp/canceled-${i}/audio.wav`)?.bytes).toEqual(value);
      expect(readSharedSoundRefMetadata(f.objects.get(`tmp/canceled-${i}/audio.wav`)?.metadata)).toBeNull();
      await bucket.delete(`tmp/canceled-${i}/audio.wav`);
    }
    expect(f.objects.size).toBe(0);
    expect(stored).not.toHaveBeenCalled();
    expect(isSharedSoundAudioKey('tmp/staged/audio.wav')).toBe(false);
    expect(await migrateSharedSoundObject(f.raw, 'tmp/staged/audio.wav')).toBeNull();
  });

  it('native SHA已校验的tmp body正式保存直接流式提交R2校验，已有canonical取消stream复用', async () => {
    const f = fixture(), bucket = createSharedSoundBucket({ SOUNDS: f.raw });
    const hash = await sha256(audio);
    await bucket.put('tmp/scan/a.wav', audio, { sha256: hash });
    const source = (await bucket.get('tmp/scan/a.wav'))!;
    const digest = vi.spyOn(crypto.subtle, 'digest');
    try {
      await bucket.put('community/1/a.wav', source.body);
      expect(digest).not.toHaveBeenCalled();
      const canonicalPut = f.calls.put.mock.calls.find(([key]) => key.startsWith('shared-sounds/'))!;
      expect(canonicalPut[1]).toBeInstanceOf(ReadableStream);
      expect(canonicalPut[2]).toMatchObject({ sha256: hash, onlyIf: { etagDoesNotMatch: '*' } });
      const duplicate = (await bucket.get('tmp/scan/a.wav'))!;
      await bucket.put('community/2/a.wav', duplicate.body);
      expect(duplicate.bodyUsed).toBe(true);
      expect(f.calls.put.mock.calls.filter(([key]) => key.startsWith('shared-sounds/'))).toHaveLength(1);
      expect(digest).not.toHaveBeenCalled();
      expect(await (await bucket.get('community/2/a.wav'))!.bytes()).toEqual(audio);
    } finally { digest.mockRestore(); }
  });

  it('native checksum与stream不符由R2拒绝且无正式引用，不信tmp自定义metadata里的哈希', async () => {
    const f = fixture(), bucket = createSharedSoundBucket({ SOUNDS: f.raw });
    const forged = '0'.repeat(64);
    f.seed('tmp/bad-checksum/a.wav', audio, { sha256: forged });
    const source = (await bucket.get('tmp/bad-checksum/a.wav'))!;
    await expect(bucket.put('community/1/a.wav', source.body)).rejects.toThrow('checksum mismatch');
    expect(f.objects.has('community/1/a.wav')).toBe(false);
    expect(f.objects.has(soundContentKey(forged))).toBe(false);
    f.seed('tmp/forged-metadata/a.wav', audio, { customMetadata: { 'osl-sha256': forged } });
    await bucket.put('community/2/a.wav', (await bucket.get('tmp/forged-metadata/a.wav'))!.body);
    expect(readSharedSoundRefMetadata((await bucket.head('community/2/a.wav'))?.customMetadata)?.sha256).toBe(await sha256(audio));
  });

  it('native checksum只用于完整body，tmp Range片段获得自己的真实hash', async () => {
    const f = fixture(), bucket = createSharedSoundBucket({ SOUNDS: f.raw });
    await bucket.put('tmp/scan/a.wav', audio, { sha256: await sha256(audio) });
    const ranged = (await bucket.get('tmp/scan/a.wav', { range: { offset: 1, length: 3 } }))!;
    await bucket.put('community/1/part.wav', ranged.body);
    expect(readSharedSoundRefMetadata((await bucket.head('community/1/part.wav'))?.customMetadata)?.sha256).toBe(await sha256(audio.slice(1, 4)));
    expect(await (await bucket.get('community/1/part.wav'))!.bytes()).toEqual(audio.slice(1, 4));
  });

  it('复制range body按实际截取字节重新hash，不错误引用完整原文件', async () => {
    const f = fixture(), bucket = createSharedSoundBucket({ SOUNDS: f.raw });
    await bucket.put('sounds/source.wav', audio);
    const ranged = (await bucket.get('sounds/source.wav', { range: { offset: 2, length: 3 } }))!;
    await bucket.put('community/1/slice.wav', ranged.body);
    const result = (await bucket.get('community/1/slice.wav'))!;
    expect(await result.bytes()).toEqual(audio.slice(2, 5));
    expect(result.size).toBe(3);
    expect(readSharedSoundRefMetadata(result.customMetadata)?.sha256).toBe(await sha256(audio.slice(2, 5)));
  });

  it('先head再range读取复用一次原始metadata，ArrayBufferView只hash所指字节', async () => {
    const f = fixture(), bucket = createSharedSoundBucket({ SOUNDS: f.raw });
    f.seed('sounds/legacy.wav', audio);
    await bucket.head('sounds/legacy.wav');
    const range = (await bucket.get('sounds/legacy.wav', { range: { offset: 1, length: 2 } }))!;
    expect(await range.bytes()).toEqual(audio.slice(1, 3));
    expect(f.calls.head).toHaveBeenCalledOnce();
    await bucket.put('sounds/view.wav', new DataView(audio.buffer, 2, 4));
    expect(await (await bucket.get('sounds/view.wav'))!.bytes()).toEqual(audio.slice(2, 6));
  });

  it('sha256不符、音频条件PUT及SSE-C明确拒绝，无逻辑指针落盘', async () => {
    const f = fixture(), bucket = createSharedSoundBucket({ SOUNDS: f.raw });
    await expect(bucket.put('community/1/a.wav', audio, { sha256: '0'.repeat(64) })).rejects.toThrow('SHA-256');
    await expect(bucket.put('community/1/a.wav', audio, { onlyIf: { etagDoesNotMatch: '*' } })).rejects.toThrow();
    await expect(bucket.put('community/1/a.wav', audio, { ssecKey: '0'.repeat(64) })).rejects.toThrow();
    expect(f.objects.size).toBe(0);
  });

  it('有界读取拒绝超100MB Blob/stream并取消stream，不接受无限流', async () => {
    const f = fixture(), bucket = createSharedSoundBucket({ SOUNDS: f.raw });
    const hugeBlob = new Blob(); Object.defineProperty(hugeBlob, 'size', { value: 100 * 1024 * 1024 + 1 });
    await expect(bucket.put('sounds/large.wav', hugeBlob)).rejects.toMatchObject({ status: 413 });
    const canceled = vi.fn(), chunk = new Uint8Array(60 * 1024 * 1024);
    const stream = new ReadableStream({ pull(controller) { controller.enqueue(chunk); }, cancel: canceled });
    await expect(bucket.put('sounds/large.wav', stream)).rejects.toMatchObject({ status: 413 });
    expect(canceled).toHaveBeenCalledOnce();
    expect(f.calls.put).not.toHaveBeenCalled();
  });

  it('引用损坏或canonical缺失失败关闭，绝不把指针JSON当音频返回', async () => {
    const f = fixture(), bucket = createSharedSoundBucket({ SOUNDS: f.raw });
    await bucket.put('sounds/a.wav', audio);
    await f.raw.delete(soundContentKey(await sha256(audio)));
    await expect(bucket.get('sounds/a.wav')).rejects.toMatchObject({ status: 500 });
    f.seed('sounds/b.wav', new TextEncoder().encode('{}'), { customMetadata: { 'osl-shared-sound': 'v1', 'osl-sha256': 'bad', 'osl-size': '2' } });
    await expect(bucket.get('sounds/b.wav')).rejects.toMatchObject({ status: 500 });
    expect(readSharedSoundRefMetadata({ 'osl-shared-sound': 'v1', 'osl-sha256': '0'.repeat(64), 'osl-size': '-1' })).toBeNull();
    expect(() => soundContentKey('../a.wav')).toThrow();
  });

  it('来源回调失败保留已存储音频；失败交由调用者处理，不能误删其它引用', async () => {
    const f = fixture(), bucket = createSharedSoundBucket({ SOUNDS: f.raw }, { onStored: async () => { throw new Error('index unavailable'); } });
    await expect(bucket.put('community/1/a.wav', audio)).rejects.toThrow('index unavailable');
    expect(await (await bucket.get('community/1/a.wav'))!.bytes()).toEqual(audio);
    expect(f.objects.has(soundContentKey(await sha256(audio)))).toBe(true);
  });

  it('mutable覆盖前先失效旧索引，前置失效失败阻止覆盖，写后索引失败也不保留旧身份', async () => {
    const f = fixture(), key = 'extra/a.wav';
    const old = new Uint8Array([1, 1, 1]); f.seed(key, old);
    const failure = createSharedSoundBucket({ SOUNDS: f.raw }, { onBeforeStored: async () => { throw new Error('invalidate unavailable'); } });
    await expect(failure.put(key, audio)).rejects.toThrow('invalidate unavailable');
    expect(f.objects.get(key)?.bytes).toEqual(old);
    let staleHash: string | null = await sha256(old);
    const observed = createSharedSoundBucket({ SOUNDS: f.raw }, {
      onBeforeStored: async () => { expect(f.objects.get(key)?.bytes).toEqual(old); staleHash = null; },
      onStored: async () => { throw new Error('index unavailable'); },
    });
    await expect(observed.put(key, audio)).rejects.toThrow('index unavailable');
    expect(staleHash).toBeNull();
    expect(await (await observed.get(key))!.bytes()).toEqual(audio);
  });
});

describe('旧资源CAS迁移', () => {
  it('大于阈值的旧原件通过DigestStream双读迁移，不做整文件WebCrypto buffer，第二读受原ETag保护', async () => {
    const restore = installDigestStream();
    const digest = vi.spyOn(crypto.subtle, 'digest');
    try {
      const f = fixture(), bytes = new Uint8Array(SHARED_SOUND_STREAM_THRESHOLD + 1).fill(23), key = 'sounds/large.wav';
      const original = f.seed(key, bytes);
      const expected = createHash('sha256').update(bytes).digest('hex');
      expect(await migrateSharedSoundObject(f.raw, key)).toEqual({ sha256: expected, size: bytes.length, migrated: true });
      expect(f.calls.get.mock.calls.filter(([path]) => path === key)).toEqual([[key], [key, { onlyIf: { etagMatches: original.etag } }]]);
      expect(f.calls.put.mock.calls.find(([path]) => path.startsWith('shared-sounds/'))?.[1]).toBeInstanceOf(ReadableStream);
      expect(digest).not.toHaveBeenCalled();
      const restored = await (await createSharedSoundBucket({ SOUNDS: f.raw }).get(key))!.bytes();
      expect(restored.byteLength).toBe(bytes.byteLength);
      expect(createHash('sha256').update(restored).digest('hex')).toBe(expected);
    } finally { digest.mockRestore(); restore(); }
  });

  it('大原件首读后ETag改变则二读拒绝，保留并发编辑且不创建错误canonical或指针', async () => {
    const restore = installDigestStream();
    try {
      const f = fixture(), bytes = new Uint8Array(SHARED_SOUND_STREAM_THRESHOLD + 1).fill(24), key = 'sounds/large.wav';
      f.seed(key, bytes);
      const originalGet = f.calls.get.getMockImplementation()!;
      let reads = 0;
      const edited = new Uint8Array([9, 8, 7, 6]);
      f.calls.get.mockImplementation(async (path, options) => {
        if (path === key && ++reads === 2) f.seed(key, edited);
        return originalGet(path, options);
      });
      expect(await migrateSharedSoundObject(f.raw, key)).toBeNull();
      expect(f.objects.get(key)?.bytes).toEqual(edited);
      expect(f.calls.put).not.toHaveBeenCalled();
    } finally { restore(); }
  });

  it('保留逻辑key和metadata，重复调用幂等、canonical只写一次', async () => {
    const f = fixture(); f.seed('sounds/old.wav', audio, { httpMetadata: { contentType: 'audio/wav' }, customMetadata: { owner: 'old' } });
    const originalUploaded = f.objects.get('sounds/old.wav')!.uploaded;
    const first = await migrateSharedSoundObject(f.raw, 'sounds/old.wav');
    expect(first).toEqual({ sha256: await sha256(audio), size: audio.length, migrated: true });
    expect(f.calls.put.mock.calls.find(([key]) => key === 'sounds/old.wav')?.[2]?.onlyIf).toEqual({ etagMatches: createHash('md5').update(audio).digest('hex') });
    expect(await migrateSharedSoundObject(f.raw, 'sounds/old.wav')).toMatchObject({ migrated: false });
    expect(f.calls.put.mock.calls.filter(([key]) => key.startsWith('shared-sounds/'))).toHaveLength(1);
    const bucket = createSharedSoundBucket({ SOUNDS: f.raw });
    expect((await bucket.head('sounds/old.wav'))?.customMetadata?.owner).toBe('old');
    expect((await bucket.head('sounds/old.wav'))?.uploaded).toEqual(originalUploaded);
    expect((await bucket.list({ prefix: 'sounds/' })).objects[0].uploaded).toEqual(originalUploaded);
    expect(await (await bucket.get('sounds/old.wav'))!.bytes()).toEqual(audio);
  });

  it('读取后出现并发编辑时CAS失败返回null，新内容完整保留', async () => {
    const f = fixture(); f.seed('community/1/old.wav', audio);
    const changed = new Uint8Array([7, 8]);
    f.setBeforePut((key, options) => { if (key === 'community/1/old.wav' && options?.onlyIf) f.seed(key, changed); });
    expect(await migrateSharedSoundObject(f.raw, 'community/1/old.wav')).toBeNull();
    expect(f.objects.get('community/1/old.wav')?.bytes).toEqual(changed);
    expect(readSharedSoundRefMetadata(f.objects.get('community/1/old.wav')?.metadata)).toBeNull();
  });

  it('静态资源仅存canonical，非法/不存在逻辑路径不迁移，拒绝传入wrapper', async () => {
    const f = fixture();
    const ref = await ensureSharedSoundContent(f.raw, audio);
    expect(ref).toEqual({ sha256: await sha256(audio), size: audio.length });
    expect([...f.objects.keys()]).toEqual([soundContentKey(ref.sha256)]);
    expect(await migrateSharedSoundObject(f.raw, 'data/a.json')).toBeNull();
    expect(await migrateSharedSoundObject(f.raw, 'sounds/missing.wav')).toBeNull();
    const wrapped = createSharedSoundBucket({ SOUNDS: f.raw });
    await expect(migrateSharedSoundObject(wrapped, 'sounds/a.wav')).rejects.toThrow('raw');
    await expect(ensureSharedSoundContent(wrapped, audio)).rejects.toThrow('raw');
    expect(isSharedSoundAudioKey('editor/1/audio.wav')).toBe(false);
  });
});

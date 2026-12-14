/** Content addressed audio storage behind the existing logical R2 paths.
 * References keep their own metadata and lifecycle; shared bytes are immutable and
 * are deliberately never deleted here. Use the raw binding for a separately
 * audited, reference-aware collector, never the application's generic janitor.
 */
import type { Env } from './env';
import { AUDIO_RE, MAX_FILE_SIZE } from './zipGuard';

export const SHARED_SOUND_PREFIX = 'shared-sounds/sha256/';
export const SHARED_SOUND_STREAM_THRESHOLD = 8 * 1024 * 1024;
const RESERVED_PREFIX = 'shared-sounds/';
const MARKER = 'osl-shared-sound';
const SHA = 'osl-sha256';
const SIZE = 'osl-size';
const ETAG = 'osl-content-etag';
const UPLOADED = 'osl-logical-uploaded';
const HEX = /^[0-9a-f]{64}$/;
type PutValue = ReadableStream | ArrayBuffer | ArrayBufferView | string | null | Blob;
export interface SharedSoundRef { sha256: string; size: number }
export interface SharedSoundStorageOptions {
  onBeforeStored?: (key: string) => Promise<void>;
  onStored?: (key: string, sha256: string, size: number) => Promise<void>;
  onDeleted?: (keys: string[]) => Promise<void>;
}
const wrapped = new WeakSet<R2Bucket>();
const originals = new WeakMap<R2Bucket,R2Bucket>();
/** Administration measures physical bytes; account quotas deliberately use the logical view. */
export const rawSharedSoundBucket = (bucket:R2Bucket):R2Bucket => originals.get(bucket) ?? bucket;
const fail = (message: string, status = 422) => Object.assign(new Error(message), { status });

export function soundContentKey(sha: string): string {
  if (!HEX.test(sha)) throw fail('Invalid sound SHA-256');
  return SHARED_SOUND_PREFIX + sha;
}
export function isSharedSoundAudioKey(key: string): boolean {
  // Canceled/uncommitted uploads must not create uncollectable canonical data.
  return /^(sounds|extra|community)\//.test(key) && AUDIO_RE.test(key);
}
const isTemporaryAudioKey = (key: string) => key.startsWith('tmp/') && AUDIO_RE.test(key);
export function readSharedSoundRefMetadata(metadata?: Record<string, string>): SharedSoundRef | null {
  if (metadata?.[MARKER] !== 'v1' || !HEX.test(metadata[SHA] ?? '') || !/^(0|[1-9]\d*)$/.test(metadata[SIZE] ?? '')) return null;
  const size = Number(metadata[SIZE]);
  return Number.isSafeInteger(size) && size <= MAX_FILE_SIZE ? { sha256: metadata[SHA], size } : null;
}
export async function sha256(bytes: ArrayBuffer | ArrayBufferView): Promise<string> {
  const data = bytes instanceof ArrayBuffer ? bytes : new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return [...new Uint8Array(await crypto.subtle.digest('SHA-256', data))].map(v => v.toString(16).padStart(2, '0')).join('');
}

async function boundedBytes(value: PutValue, expectedSize?: number): Promise<Uint8Array> {
  if (expectedSize !== undefined && (!Number.isSafeInteger(expectedSize) || expectedSize < 0 || expectedSize > MAX_FILE_SIZE)) {
    if (value instanceof ReadableStream) await value.cancel().catch(() => {});
    throw fail('音效文件超过 100MB 上限', 413);
  }
  let bytes: Uint8Array;
  if (value === null) bytes = new Uint8Array();
  else if (typeof value === 'string') bytes = new TextEncoder().encode(value);
  else if (value instanceof ArrayBuffer) bytes = new Uint8Array(value);
  else if (ArrayBuffer.isView(value)) bytes = new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  else if (value instanceof Blob) {
    if (value.size > MAX_FILE_SIZE) throw fail('音效文件超过 100MB 上限', 413);
    bytes = new Uint8Array(await value.arrayBuffer());
  } else {
    const reader = value.getReader();
    const chunks: Uint8Array[] = [];
    let length = 0;
    // R2 reads have a known size: allocate once rather than retaining two copies.
    const output = expectedSize === undefined ? undefined : new Uint8Array(expectedSize);
    try {
      for (;;) {
        const next = await reader.read();
        if (next.done) break;
        if (!(next.value instanceof Uint8Array)) throw fail('音效数据流格式非法');
        length += next.value.byteLength;
        if (length > MAX_FILE_SIZE || (output && length > output.byteLength)) throw fail('音效文件超过已声明大小或 100MB 上限', 413);
        if (output) output.set(next.value, length - next.value.byteLength);
        else chunks.push(next.value);
      }
    } catch (error) {
      await reader.cancel().catch(() => {});
      throw error;
    } finally { reader.releaseLock(); }
    if (output) {
      if (length !== output.byteLength) throw fail('音效文件大小与读取结果不符');
      return output;
    }
    bytes = new Uint8Array(length);
    let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  }
  if (bytes.byteLength > MAX_FILE_SIZE) throw fail('音效文件超过 100MB 上限', 413);
  if (expectedSize !== undefined && bytes.byteLength !== expectedSize) throw fail('音效文件大小与读取结果不符');
  return bytes;
}

function checksumHex(value: NonNullable<R2PutOptions['sha256']>): string {
  if (typeof value === 'string') return value.toLowerCase();
  const bytes = value instanceof ArrayBuffer ? new Uint8Array(value) : new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  return [...bytes].map(v => v.toString(16).padStart(2, '0')).join('');
}
function nativeContentRef(object: R2Object): SharedSoundRef | null {
  const checksum = object.checksums?.sha256;
  if (!checksum || checksum.byteLength !== 32 || !Number.isSafeInteger(object.size) || object.size < 0 || object.size > MAX_FILE_SIZE) return null;
  return { sha256: checksumHex(checksum), size: object.size };
}
async function storeContent(
  bucket: R2Bucket,
  bytes: Uint8Array,
  expectedSha?: R2PutOptions['sha256'],
  writes?: Map<string, Promise<R2Object>>,
): Promise<{ ref: SharedSoundRef; object: R2Object }> {
  const ref = { sha256: await sha256(bytes), size: bytes.byteLength };
  if (expectedSha !== undefined && checksumHex(expectedSha) !== ref.sha256) throw fail('音效内容与 SHA-256 不符');
  let operation = writes?.get(ref.sha256);
  if (!operation) {
    operation = (async () => {
      const key = soundContentKey(ref.sha256);
      const existing = await bucket.head(key);
      if (existing) {
        if (existing.size !== ref.size) throw fail('共享音效内容校验失败', 500);
        return existing;
      }
      // Conditional create protects immutability across Worker isolates as well.
      const object = await bucket.put(key, bytes, {
        onlyIf: { etagDoesNotMatch: '*' }, sha256: ref.sha256,
        httpMetadata: { contentType: 'application/octet-stream' },
      }) ?? await bucket.head(key);
      if (!object || object.size !== ref.size) throw fail('共享音效写入失败', 500);
      return object;
    })();
    writes?.set(ref.sha256, operation);
  }
  try { return { ref, object: await operation }; }
  finally { if (writes?.get(ref.sha256) === operation) writes.delete(ref.sha256); }
}

/** A raw R2 checksum was verified by R2 when the staging object was uploaded.
 * Keep its known-length R2 body as a stream and have R2 verify it again while
 * creating canonical content. Custom metadata is never accepted as this proof.
 */
async function storeVerifiedStream(
  bucket: R2Bucket,
  body: ReadableStream,
  ref: SharedSoundRef,
  writes?: Map<string, Promise<R2Object>>,
): Promise<{ ref: SharedSoundRef; object: R2Object }> {
  let operation = writes?.get(ref.sha256);
  if (operation) await body.cancel().catch(() => {});
  else {
    operation = (async () => {
      try {
        const key = soundContentKey(ref.sha256);
        const existing = await bucket.head(key);
        if (existing) {
          await body.cancel().catch(() => {});
          if (existing.size !== ref.size) throw fail('共享音效内容校验失败', 500);
          return existing;
        }
        let object = await bucket.put(key, body, { onlyIf: { etagDoesNotMatch: '*' }, sha256: ref.sha256,
          httpMetadata: { contentType: 'application/octet-stream' } });
        if (!object) { await body.cancel().catch(() => {}); object = await bucket.head(key); }
        if (!object || object.size !== ref.size) throw fail('共享音效写入失败', 500);
        return object;
      } catch (error) { await body.cancel().catch(() => {}); throw error; }
    })();
    writes?.set(ref.sha256, operation);
  }
  try { return { ref, object: await operation }; }
  finally { if (writes?.get(ref.sha256) === operation) writes.delete(ref.sha256); }
}

/** For bundled static samples: store only immutable bytes, without a logical reference. */
export async function ensureSharedSoundContent(bucket: R2Bucket, value: PutValue): Promise<SharedSoundRef> {
  if (wrapped.has(bucket)) throw fail('Shared content writes require the raw R2 binding', 500);
  return (await storeContent(bucket, await boundedBytes(value))).ref;
}
function pointerOptions(ref: SharedSoundRef, content: R2Object, options?: R2PutOptions, uploaded?: Date): R2PutOptions {
  const metadata: Record<string, string> = { ...options?.customMetadata, [MARKER]: 'v1', [SHA]: ref.sha256, [SIZE]: String(ref.size), [ETAG]: content.etag };
  delete metadata[UPLOADED];
  if (uploaded) metadata[UPLOADED] = uploaded.toISOString();
  return {
    httpMetadata: options?.httpMetadata,
    customMetadata: metadata,
    ...(options?.storageClass ? { storageClass: options.storageClass } : {}),
  };
}
const pointerBody = (ref: SharedSoundRef) => JSON.stringify({ kind: 'osl-shared-sound', version: 1, ...ref });

/** Cloudflare's native DigestStream does not retain input chunks:
 * https://developers.cloudflare.com/workers/runtime-apis/web-crypto/#constructors
 * A second, ETag-conditional R2 read supplies the known-length body for storage.
 */
async function digestLargeSource(source: R2ObjectBody): Promise<string> {
  if (!Number.isSafeInteger(source.size) || source.size < 0 || source.size > MAX_FILE_SIZE) {
    await source.body.cancel().catch(() => {});
    throw fail('音效文件超过 100MB 上限', 413);
  }
  if (typeof crypto.DigestStream !== 'function') {
    await source.body.cancel().catch(() => {});
    throw fail('当前运行环境不支持大音效流式校验', 500);
  }
  const digest = new crypto.DigestStream('SHA-256');
  const completed = digest.digest;
  void completed.catch(() => {});
  const reader = source.body.getReader(), writer = digest.getWriter();
  let length = 0;
  try {
    for (;;) {
      const next = await reader.read();
      if (next.done) break;
      if (!(next.value instanceof Uint8Array)) throw fail('音效数据流格式非法');
      length += next.value.byteLength;
      if (length > source.size || length > MAX_FILE_SIZE) throw fail('音效文件超过已声明大小或 100MB 上限', 413);
      await writer.write(next.value);
    }
    if (length !== source.size) throw fail('音效文件大小与读取结果不符');
    await writer.close();
    return checksumHex(await completed);
  } catch (error) {
    await reader.cancel().catch(() => {});
    await writer.abort(error).catch(() => {});
    await completed.catch(() => {});
    throw error;
  } finally { reader.releaseLock(); writer.releaseLock(); }
}

/** CAS migration: a concurrent edit wins; its logical object is never overwritten. */
export async function migrateSharedSoundObject(bucket: R2Bucket, key: string): Promise<(SharedSoundRef & { migrated: boolean }) | null> {
  if (wrapped.has(bucket)) throw fail('Migration requires the raw R2 binding', 500);
  if (!isSharedSoundAudioKey(key)) return null;
  let source = await bucket.get(key);
  if (!source) return null;
  let current: SharedSoundRef | null;
  try { current = logicalRef(source); }
  catch (error) { await source.body.cancel().catch(() => {}); throw error; }
  if (current) {
    await source.body.cancel();
    const content = await bucket.head(soundContentKey(current.sha256));
    if (!content || content.size !== current.size) throw fail('共享音效内容缺失', 500);
    return { ...current, migrated: false };
  }
  const native = nativeContentRef(source);
  let stored: { ref: SharedSoundRef; object: R2Object };
  if (native) stored = await storeVerifiedStream(bucket, source.body, native);
  else if (source.size > SHARED_SOUND_STREAM_THRESHOLD) {
    const hash = await digestLargeSource(source);
    const fresh = await bucket.get(key, { onlyIf: { etagMatches: source.etag } });
    if (!fresh || !('body' in fresh) || !fresh.body) return null;
    if (fresh.size !== source.size) { await fresh.body.cancel().catch(() => {}); return null; }
    source = fresh;
    stored = await storeVerifiedStream(bucket, fresh.body, { sha256: hash, size: fresh.size });
  } else stored = await storeContent(bucket, await boundedBytes(source.body, source.size));
  const { ref, object } = stored;
  const result = await bucket.put(key, pointerBody(ref), {
    ...pointerOptions(ref, object, { httpMetadata: source.httpMetadata, customMetadata: source.customMetadata, storageClass: source.storageClass }, source.uploaded),
    onlyIf: { etagMatches: source.etag },
  });
  return result ? { ...ref, migrated: true } : null;
}

function resolvedObject(logical: R2Object, content: R2Object, ref: SharedSoundRef): R2Object | R2ObjectBody {
  const result: R2Object = {
    key: logical.key, version: logical.version, size: ref.size,
    etag: content.etag, httpEtag: content.httpEtag,
    checksums: content.checksums, uploaded: logicalUploaded(logical),
    httpMetadata: logical.httpMetadata, customMetadata: logical.customMetadata,
    storageClass: logical.storageClass, range: content.range,
    writeHttpMetadata(headers: Headers) { logical.writeHttpMetadata(headers); },
  };
  if ('body' in content && content.body) {
    const body = content as R2ObjectBody;
    Object.assign(result, {
      get body() { return body.body; },
      arrayBuffer: () => body.arrayBuffer(),
      bytes: () => body.bytes(),
      text: () => body.text(),
      json: <T>() => body.json<T>(),
      async blob() { return new Blob([await body.arrayBuffer()], { type: logical.httpMetadata?.contentType ?? '' }); },
    });
    Object.defineProperty(result, 'bodyUsed', { enumerable: true, get: () => body.bodyUsed });
    return result as R2ObjectBody;
  }
  return result;
}
function logicalUploaded(object: R2Object): Date {
  const saved = object.customMetadata?.[UPLOADED];
  if (!saved) return object.uploaded;
  const date = new Date(saved);
  if (!Number.isFinite(date.getTime())) throw fail('共享音效引用时间非法', 500);
  return date;
}
function withoutBody(object: R2Object): R2Object {
  const { key, version, size, etag, httpEtag, checksums, uploaded, httpMetadata, customMetadata, storageClass } = object;
  return { key, version, size, etag, httpEtag, checksums, uploaded, httpMetadata, customMetadata, storageClass,
    writeHttpMetadata: headers => object.writeHttpMetadata(headers) };
}
function conditionsPass(object: R2Object, condition?: R2Conditional | Headers): boolean {
  if (!condition) return true;
  const headers = condition instanceof Headers;
  const value: R2Conditional = headers ? {
    etagMatches: condition.get('if-match') ?? undefined,
    etagDoesNotMatch: condition.get('if-none-match') ?? undefined,
    uploadedBefore: condition.has('if-unmodified-since') ? new Date(condition.get('if-unmodified-since')!) : undefined,
    uploadedAfter: condition.has('if-modified-since') ? new Date(condition.get('if-modified-since')!) : undefined,
    secondsGranularity: true,
  } : condition;
  const matches = (tags: string, weak: boolean) => tags.split(',').some(tag => {
    const clean = tag.trim();
    if (clean === '*') return true;
    if (!weak && clean.startsWith('W/')) return false;
    return clean.replace(/^W\//, '').replace(/^"|"$/g, '') === object.etag;
  });
  if (value.etagMatches !== undefined && !matches(value.etagMatches, false)) return false;
  if (value.etagDoesNotMatch !== undefined && matches(value.etagDoesNotMatch, true)) return false;
  const millis = (date: Date) => value.secondsGranularity ? Math.floor(date.getTime() / 1000) : date.getTime();
  const uploaded = millis(object.uploaded);
  // RFC 7232: entity tags take precedence over the corresponding date headers.
  if (value.etagMatches === undefined && value.uploadedBefore && uploaded > millis(value.uploadedBefore)) return false;
  if (value.etagDoesNotMatch === undefined && value.uploadedAfter && uploaded <= millis(value.uploadedAfter)) return false;
  return true;
}
function safeInternal(key: string): void {
  if (key.startsWith(RESERVED_PREFIX)) throw fail('共享音效存储路径不能直接修改', 403);
}
function logicalRef(object: R2Object | null): SharedSoundRef | null {
  const ref = readSharedSoundRefMetadata(object?.customMetadata);
  if (!ref && object?.customMetadata?.[MARKER] !== undefined) throw fail('共享音效引用元数据非法', 500);
  return ref;
}

/** Wrap only registered library audio paths. Staging objects remain disposable raw
 * files; their native SHA checksum permits streaming promotion on final save.
 */
export function createSharedSoundBucket(env: Pick<Env, 'SOUNDS'>, hooks: SharedSoundStorageOptions = {}): R2Bucket {
  const bucket = env.SOUNDS;
  if (wrapped.has(bucket)) return bucket;
  const streams = new WeakMap<ReadableStream, { ref: SharedSoundRef | null; object: R2ObjectBody; shared: boolean }>();
  const rememberRaw = (object: R2Object | R2ObjectBody | null, options?: R2GetOptions) => {
    if (object && 'body' in object && object.body && !options?.range) {
      const source = object as R2ObjectBody;
      streams.set(source.body, { ref: nativeContentRef(source), object: source, shared: false });
    }
    return object;
  };
  // Serving code commonly does HEAD then a ranged GET in the same request.
  // Reuse that one metadata snapshot once; writes/deletes invalidate it.
  // Deduplicate identical canonical writes only within this per-request wrapper, never across requests.
  const heads = new Map<string, R2Object | null>();
  const writes = new Map<string, Promise<R2Object>>();
  const api = {
    async head(key: string) {
      if (key.startsWith(RESERVED_PREFIX)) return null;
      const logical = await bucket.head(key);
      heads.set(key, logical);
      const ref = isSharedSoundAudioKey(key) ? logicalRef(logical) : null;
      if (!logical || !ref) return logical;
      const content = await bucket.head(soundContentKey(ref.sha256));
      if (!content || content.size !== ref.size) throw fail('共享音效内容缺失', 500);
      return resolvedObject(logical, content, ref);
    },
    async get(key: string, options?: R2GetOptions) {
      if (key.startsWith(RESERVED_PREFIX)) return null;
      if (!isSharedSoundAudioKey(key)) {
        const object = await bucket.get(key, options as R2GetOptions & { onlyIf: R2Conditional });
        return isTemporaryAudioKey(key) ? rememberRaw(object, options) : object;
      }
      // A plain legacy read remains a single GET. Ranged reads first inspect
      // metadata because applying an audio range to a tiny pointer can fail.
      const logical = options?.range ? (heads.has(key) ? heads.get(key)! : await bucket.head(key)) : await bucket.get(key, options as R2GetOptions & { onlyIf: R2Conditional });
      heads.delete(key);
      let ref: SharedSoundRef | null;
      try { ref = logicalRef(logical); }
      catch (error) { if (logical && 'body' in logical) await (logical as R2ObjectBody).body.cancel().catch(() => {}); throw error; }
      if (!logical || !ref) return rememberRaw(options?.range ? await bucket.get(key, options as R2GetOptions & { onlyIf: R2Conditional }) : logical, options);
      if ('body' in logical && logical.body) await (logical as R2ObjectBody).body.cancel();
      if (options?.ssecKey !== undefined) throw fail('Shared audio does not support SSE-C');
      // Check logical upload dates and real audio ETags, never the small pointer's ETag.
      if (options?.onlyIf) {
        const content = await bucket.head(soundContentKey(ref.sha256));
        if (!content || content.size !== ref.size) throw fail('共享音效内容缺失', 500);
        const metadata = resolvedObject(logical, content, ref);
        if (!conditionsPass(metadata, options.onlyIf)) return withoutBody(metadata);
      }
      const content = await bucket.get(soundContentKey(ref.sha256), options?.range ? { range: options.range } : undefined);
      if (!content || content.size !== ref.size) throw fail('共享音效内容缺失', 500);
      const result = resolvedObject(logical, content, ref) as R2ObjectBody;
      if (!options?.range) streams.set(result.body, { ref, object: result, shared: true });
      return result;
    },
    async put(key: string, value: PutValue, options?: R2PutOptions) {
      safeInternal(key);
      heads.delete(key);
      if (!isSharedSoundAudioKey(key)) return bucket.put(key, value, options as R2PutOptions & { onlyIf: R2Conditional });
      const unsupported = ['onlyIf', 'ssecKey', 'md5', 'sha1', 'sha384', 'sha512'] as const;
      if (unsupported.some(name => options?.[name] !== undefined)) throw fail('Shared audio conditional/encrypted/checksummed writes require an explicit adapter');
      let stored: { ref: SharedSoundRef; object: R2Object };
      const trusted = value instanceof ReadableStream ? streams.get(value) : undefined;
      if (trusted && !trusted.object.bodyUsed && !(value as ReadableStream).locked) {
        streams.delete(value as ReadableStream);
        if (trusted.ref) {
          if (options?.sha256 !== undefined && checksumHex(options.sha256) !== trusted.ref.sha256) throw fail('音效内容与 SHA-256 不符');
          if (trusted.shared) {
            await (value as ReadableStream).cancel();
            stored = { ref: trusted.ref, object: trusted.object };
          } else stored = await storeVerifiedStream(bucket, value as ReadableStream, trusted.ref, writes);
        } else stored = await storeContent(bucket, await boundedBytes(value, trusted.object.size), options?.sha256, writes);
      } else {
        stored = await storeContent(bucket, await boundedBytes(value), options?.sha256, writes);
      }
      // Invalidate mutable source attribution before changing a live pointer.
      // Failure prevents the overwrite; a later indexing failure cannot expose
      // the stale old content hash as the new audio's source.
      await hooks.onBeforeStored?.(key);
      const logical = await bucket.put(key, pointerBody(stored.ref), pointerOptions(stored.ref, stored.object, options));
      await hooks.onStored?.(key, stored.ref.sha256, stored.ref.size);
      return withoutBody(resolvedObject(logical, stored.object, stored.ref));
    },
    async delete(keys: string | string[]) {
      const items = typeof keys === 'string' ? [keys] : keys;
      items.forEach(safeInternal);
      items.forEach(key => heads.delete(key));
      await bucket.delete(keys);
      await hooks.onDeleted?.(items);
    },
    async list(options?: R2ListOptions) {
      if (options?.prefix?.startsWith(RESERVED_PREFIX)) return { objects: [], truncated: false, delimitedPrefixes: [] };
      const include = [...new Set([...(options?.include ?? []), 'customMetadata' as const])];
      const result = await bucket.list({ ...options, include });
      return { ...result,
        objects: result.objects.filter(o => !o.key.startsWith(RESERVED_PREFIX)).map(object => {
          const ref = isSharedSoundAudioKey(object.key) ? logicalRef(object) : null;
          if (!ref) return object;
          const etag = object.customMetadata?.[ETAG] ?? object.etag;
          return { ...withoutBody(object), size: ref.size, etag, httpEtag: `"${etag}"`, uploaded: logicalUploaded(object) };
        }),
        delimitedPrefixes: (result.delimitedPrefixes ?? []).filter(prefix => !prefix.startsWith(RESERVED_PREFIX)),
      };
    },
    async createMultipartUpload(key: string, options?: R2MultipartOptions) {
      safeInternal(key);
      if (isSharedSoundAudioKey(key)) throw fail('音效文件需要完整校验，请通过普通上传写入');
      return bucket.createMultipartUpload(key, options);
    },
    resumeMultipartUpload(key: string, uploadId: string) {
      safeInternal(key);
      if (isSharedSoundAudioKey(key)) throw fail('音效文件需要完整校验，请通过普通上传写入');
      return bucket.resumeMultipartUpload(key, uploadId);
    },
  } as unknown as R2Bucket;
  wrapped.add(api);
  originals.set(api,bucket);
  return api;
}

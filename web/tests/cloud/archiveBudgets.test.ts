/* eslint-disable @typescript-eslint/no-explicit-any -- 小型 R2 / WASM 夹具。 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { deflateSync, gzipSync, zipSync } from 'fflate';
import { extractZipEntry, readZipEntries } from '../../cloud/src/zipReader';
import { installBoundedOutputFs } from '../../cloud/src/boundedWasmFs';
import { ArchiveOutputBudget } from '../../cloud/src/archiveBudget';

function zipMember(data: Uint8Array, declared = data.length) {
  const raw = deflateSync(data);
  const bytes = new Uint8Array(30 + raw.length);
  bytes.set([0x50, 0x4b, 0x03, 0x04]);
  bytes.set(raw, 30);
  const bucket = {
    head: async () => ({ size: bytes.length }),
    get: async (_key: string, options: any = {}) => {
      const range = options.range;
      const part = range ? bytes.subarray(range.offset, range.offset + range.length) : bytes;
      return { size: part.length, body: new Response(part).body, arrayBuffer: async () => part.slice().buffer };
    },
  } as any;
  const gzip = gzipSync(data);
  const crc32 = new DataView(gzip.buffer, gzip.byteOffset + gzip.byteLength - 8, 4).getUint32(0, true);
  return { bucket, entry: { name: 'ok.wav', dir: false, size: declared, compressed: raw.length, method: 8, crc32, localOffset: 0 } };
}

describe('actual archive output budgets', () => {
  it('rejects ZIP output larger than the central-directory declaration before accepting bytes', async () => {
    const { bucket, entry } = zipMember(new Uint8Array(64).fill(65), 1);
    await expect(extractZipEntry(bucket, 'pack.zip', entry)).rejects.toMatchObject({ status: 422 });
  });

  it('keeps normal ZIP decoding byte exact with a small budget', async () => {
    const data = new Uint8Array([1, 2, 3, 4, 5]);
    const { bucket, entry } = zipMember(data);
    await expect(extractZipEntry(bucket, 'pack.zip', entry, 5)).resolves.toEqual(data);
    await expect(extractZipEntry(bucket, 'pack.zip', entry, 4)).rejects.toMatchObject({ status: 422 });
  });
  it('rejects a length-preserving ZIP checksum mismatch', async () => {
    const { bucket, entry } = zipMember(new Uint8Array([1,2,3]));
    await expect(extractZipEntry(bucket, 'pack.zip', {...entry, crc32: entry.crc32 ^ 1})).rejects.toMatchObject({status:422});
  });
  it('checks the central CRC for store and deflate including the empty store entry', async()=>{
    for(const level of [0,6] as const) for(const input of [new Uint8Array([1,2,3,4]),new Uint8Array()]){
      const zip=zipSync({'clip.wav':input},{level});
      const bucket={head:async()=>({size:zip.length}),get:async(_k:string,{range}:any)=>{
        const part=zip.slice(range.offset,range.offset+range.length);return {body:new Response(part).body,arrayBuffer:async()=>part.buffer};
      }} as any;
      const [entry]=await readZipEntries(bucket,'zip');
      await expect(extractZipEntry(bucket,'zip',entry)).resolves.toEqual(input);
      const cd=Buffer.from(zip).indexOf(Buffer.from([0x50,0x4b,1,2]));zip[cd+16]^=1;
      const [bad]=await readZipEntries(bucket,'zip');
      await expect(extractZipEntry(bucket,'zip',bad)).rejects.toThrow(/CRC32/);
    }
  });

  it('cancels a stream once its actual byte budget is exceeded', async () => {
    const { readBoundedStream } = await import('../../cloud/src/archiveBudget');
    let cancelled = false;
    const stream = new ReadableStream<Uint8Array>({
      start(c) { c.enqueue(new Uint8Array(4)); c.enqueue(new Uint8Array(4)); },
      cancel() { cancelled = true; },
    });
    await expect(readBoundedStream(stream as any, 5)).rejects.toMatchObject({ status: 422 });
    expect(cancelled).toBe(true);
  });

  it('does not allocate according to a forged gzip ISIZE', async () => {
    const { decodeGzip } = await import('../../cloud/src/archiveBudget');
    const data = new Uint8Array(64).fill(65);
    const gzip = gzipSync(data);
    gzip.fill(255, gzip.length - 4);
    await expect(decodeGzip(new Response(gzip).body as any, 16)).rejects.toMatchObject({ status: 422 });
    await expect(decodeGzip(new Response(gzipSync(data)).body as any, 64)).resolves.toEqual(data);
  });

  it('bounds bzip2 before RLE output growth and preserves the normal fixture', async () => {
    const { decodeBzip2 } = await import('../../cloud/src/boundedBzip2');
    const bytes = new Uint8Array(readFileSync('cloud/.fixtures/pack.tar.bz2'));
    expect(() => decodeBzip2(bytes, 512)).toThrow(/预算|上限/);
    expect(decodeBzip2(bytes, 32768)).toEqual(new Uint8Array(readFileSync('cloud/.fixtures/pack.tar')));
    expect(() => decodeBzip2(bytes.subarray(0, bytes.length - 8), 32768)).toThrow();
    // Python bz2.compress(bytes(range(256)) * 2): includes the full byte alphabet.
    const alphabet = new Uint8Array(Buffer.from('QlpoOTFBWSZTWS9yhSYAAAD/////////////////////////////////////////////sAFgACqqoCYCYAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAkwAEwABMAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAEmAAmAAJgAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAB/UBQJA0EQV/yDIOhCEoUhaGP/Q1DkPRBEUSRNFEVRZF0YRlGkbRxHUeR9IEhSJI0kSVJknShKUqStLEtS5L0wTFMkzTRNU2TdOE5TpO08T1Pk/UBQVCUNRFFUZR1IUlSlLUxTVOU9UFRVJU1UVVVlXVhWVaVtXFdV5X1gWFYljWRZVmWdaFpWpa1sW1blvXBcVyXNdF1XZd14Xlel7XxfV+X9gGBYJg2EYVhmHYhiWKYtjGNY5j2QZFkmTZRlWWZdmGZZpm2cZ1nmfaBoWiaNpGlaZp2oalqmraxrWua9sGxbJs20bVtm3bhuW6btvG9b5v3AcFwnDcRxXGcdyHJcpy3Mc1znPdB0XSdN1HVdZ13Ydl2nbdx3Xed94HheJ43keV5nneh6Xqet7Hte573wfF8nzfR9X2fd+H5fp+38f1/hdyRThQkC9yhSYA=', 'base64'));
    expect(decodeBzip2(alphabet, 512)).toEqual(Uint8Array.from({ length:512 }, (_,i) => i % 256));
  });

  it('gives every generated WASM memory a hard maximum without changing source binaries', async () => {
    const { limitWasmMemory } = await import('../../cloud/scripts/wasmMemory.mjs');
    for (const name of ['unrar', '7zz', 'xz']) {
      const bytes = new Uint8Array(readFileSync(`cloud/wasm/${name}.wasm`));
      const limited = limitWasmMemory(bytes, 512);
      expect(WebAssembly.validate(limited)).toBe(true);
      expect(limited).not.toEqual(bytes);
    }
    // Tiny exported memory: initial 1 page, no maximum.
    const tiny = new Uint8Array([0,97,115,109,1,0,0,0,5,3,1,0,1,7,10,1,6,109,101,109,111,114,121,2,0]);
    const instance = await WebAssembly.instantiate(limitWasmMemory(tiny, 2));
    const memory = instance.instance.exports.memory as WebAssembly.Memory;
    expect(memory.grow(1)).toBe(1);
    expect(() => memory.grow(1)).toThrow(RangeError);
    expect(() => limitWasmMemory(tiny, 0)).toThrow();
  });

  it('rejects alternate MEMFS output and truncate paths before growing storage', () => {
    const ops: any = { write() { throw new Error('unguarded write'); }, mmap() {}, msync() {} };
    const nodeOps: any = { setattr(n: any, attr: any) { n.usedBytes = attr.size; } };
    const node: any = { path: '/out/a.wav', stream_ops: ops, node_ops: nodeOps, usedBytes: 0, contents: null };
    const fs: any = { writeFile() {}, lookupPath() { return { node }; }, unlink() {}, getPath(n: any) { return n.path; } };
    const budget = new ArchiveOutputBudget(8, 8);
    const output = installBoundedOutputFs(fs, 8, budget);
    output.select('/out/a.wav', 8);
    expect(ops.write({ node }, new Uint8Array(4), 0, 4, 0)).toBe(4);
    expect(node.contents.length).toBe(4);
    expect(() => ops.write({ node }, new Uint8Array(5), 0, 5, 4)).toThrow(/预算/);
    expect(() => nodeOps.setattr(node, { size: 9 })).toThrow(/预算/);
    expect(() => ops.mmap({ node })).toThrow(/映射/);
    node.path = '/in/pack.7z';
    expect(() => ops.write({ node }, new Uint8Array(1), 0, 1, 0)).toThrow(/路径/);
    expect(node.usedBytes).toBe(4);
    output.restore();
  });

  it('counts cumulative actual output across entries without resetting on file changes', () => {
    const budget = new ArchiveOutputBudget(7, 7);
    budget.consume(4);
    expect(() => budget.consume(4)).toThrow(/预算/);
    expect(budget.used).toBe(4);
    budget.consume(3);
    expect(budget.used).toBe(7);
  });

  it('P1-5: rejects bzip2 bit flips via CRC, enforces exact output boundary, and stops RLE bombs', async () => {
    const { decodeBzip2 } = await import('../../cloud/src/boundedBzip2');
    const packBytes = new Uint8Array(readFileSync('cloud/.fixtures/pack.tar.bz2'));
    const packTar = new Uint8Array(readFileSync('cloud/.fixtures/pack.tar'));

    // Exact budget boundary
    expect(decodeBzip2(packBytes, packTar.length)).toEqual(packTar);
    expect(() => decodeBzip2(packBytes, packTar.length - 1)).toThrow(/预算|上限/);

    // Single-bit corruption must fail CRC verification with HTTP 422
    const corrupted = packBytes.slice();
    corrupted[10] ^= 1;
    let crcErr: unknown;
    try {
      decodeBzip2(corrupted, packTar.length);
    } catch (e) {
      crcErr = e;
    }
    expect(crcErr).toMatchObject({ status: 422 });
    expect(String((crcErr as Error)?.message)).toMatch(/CRC mismatch/);

    // High-ratio RLE bomb: Python bz2.compress(b'\x00' * 131072) (60B -> 128KiB)
    const zeroBomb = new Uint8Array(
      Buffer.from('QlpoOTFBWSZTWbOzF34AAQHAAMAAAAggADCAKmlWALGAcXckU4UJCzsxd+A=', 'base64'),
    );
    expect(() => decodeBzip2(zeroBomb, 4096)).toThrow(/预算|上限/);
    const decoded = decodeBzip2(zeroBomb, 131072);
    expect(decoded.length).toBe(131072);
    expect(decoded.every((b) => b === 0)).toBe(true);

    // Corrupt ONLY the combined stream CRC in the EOS trailer; must fail with 422
    const badCombined = zeroBomb.slice();
    badCombined[40] ^= 1;
    let combinedErr: unknown;
    try {
      decodeBzip2(badCombined, 131072);
    } catch (e) {
      combinedErr = e;
    }
    expect(combinedErr).toMatchObject({ status: 422 });
    expect(String((combinedErr as Error)?.message)).toMatch(/Combined CRC mismatch/);
  });

  it('P1-5: seeded fuzzing (200 cases) on decodeBzip2 never escapes budget or throws non-422', async () => {
    const { decodeBzip2 } = await import('../../cloud/src/boundedBzip2');
    const packBytes = new Uint8Array(readFileSync('cloud/.fixtures/pack.tar.bz2'));
    let state = 0x51a7f00d;
    const next = () => {
      state = (state + 0x6d2b79f5) >>> 0;
      let t = Math.imul(state ^ (state >>> 15), 1 | state);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };

    for (let i = 0; i < 200; i += 1) {
      const limit = 1 + Math.floor(next() * 4096);
      let input: Uint8Array;
      const mode = i % 4;
      if (mode === 0) {
        // Random garbage bytes
        const len = Math.floor(next() * 64);
        input = Uint8Array.from({ length: len }, () => Math.floor(next() * 256));
      } else if (mode === 1) {
        // Truncated valid archive
        const len = Math.floor(next() * packBytes.length);
        input = packBytes.subarray(0, len);
      } else if (mode === 2) {
        // Bit-flipped valid archive
        input = packBytes.slice();
        const flips = 1 + Math.floor(next() * 3);
        for (let f = 0; f < flips; f += 1) {
          const pos = Math.floor(next() * input.length);
          input[pos] ^= 1 << Math.floor(next() * 8);
        }
      } else {
        // Valid magic/method with invalid or extreme blocksize byte
        input = packBytes.slice();
        input[3] = Math.floor(next() * 256);
      }

      try {
        const out = decodeBzip2(input, limit);
        expect(out).toBeInstanceOf(Uint8Array);
        expect(out.length).toBeLessThanOrEqual(limit);
      } catch (e) {
        expect(e).toMatchObject({ status: 422 });
      }
    }
  });

  it('P1-5: guardZipEntries and ArchiveOutputBudget reject unsafe entries and compression bombs', async () => {
    const { guardZipEntries } = await import('../../cloud/src/zipGuard');
    const badCases = [
      [{ name: 'a.wav', dir: false, size: 10, compressed: 5 }, { name: 'a.wav', dir: false, size: 10, compressed: 5 }],
      [{ name: '../evil.wav', dir: false, size: 10, compressed: 5 }],
      [{ name: 'dir/..\\evil.wav', dir: false, size: 10, compressed: 5 }],
      [{ name: 'run.exe', dir: false, size: 10, compressed: 5 }],
      [{ name: 'bad\u0007name.wav', dir: false, size: 10, compressed: 5 }],
      [{ name: 'C:/Windows/a.wav', dir: false, size: 10, compressed: 5 }],
    ];
    for (const entries of badCases) {
      const verdict = guardZipEntries(entries);
      expect(verdict.ok).toBe(false);
      expect(verdict.reasons.length).toBeGreaterThan(0);
    }
    expect(guardZipEntries([{ name: 'ok.wav', dir: false, size: 10, compressed: 5 }]).ok).toBe(true);

    // Ratio bomb enforcement: > 50 MiB actual output with ratio > 100
    const bombBudget = new ArchiveOutputBudget(100 * 1024 * 1024, 1024);
    expect(() => bombBudget.consume(51 * 1024 * 1024)).toThrow(/压缩炸弹/);
    expect(bombBudget.used).toBe(0);
  });
});

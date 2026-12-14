import { createHash } from 'node:crypto';

// workerd exposes crypto.DigestStream. The Node test runtime needs an incremental digest sink.
export function installDigestStream() {
  const prior = Object.getOwnPropertyDescriptor(crypto, 'DigestStream');
  class TestDigestStream extends WritableStream<ArrayBuffer | ArrayBufferView> {
    digest: Promise<ArrayBuffer>;
    constructor(algorithm: string) {
      if (algorithm !== 'SHA-256') throw new TypeError('Unsupported digest algorithm: '+algorithm);
      const hash = createHash('sha256');
      let resolve!: (value: ArrayBuffer) => void, reject!: (reason: unknown) => void;
      const completed = new Promise<ArrayBuffer>((yes, no) => { resolve = yes; reject = no; });
      super({
        write(chunk) { hash.update(chunk instanceof ArrayBuffer ? new Uint8Array(chunk) : new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength)); },
        close() { resolve(Uint8Array.from(hash.digest()).buffer); },
        abort(reason) { reject(reason); },
      });
      this.digest = completed;
    }
  }
  Object.defineProperty(crypto, 'DigestStream', { configurable: true, value: TestDigestStream });
  return () => { if (prior) Object.defineProperty(crypto, 'DigestStream', prior); else Reflect.deleteProperty(crypto, 'DigestStream'); };
}

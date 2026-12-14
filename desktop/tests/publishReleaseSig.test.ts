import { describe, it, expect } from 'vitest';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
// @ts-expect-error untyped mjs release script
import { verifyUpdaterSignature } from '../scripts/publish-release.mjs';

function makeMinisignPair() {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const spki = publicKey.export({ type: 'spki', format: 'der' }) as Buffer;
  const rawPub = spki.subarray(spki.length - 32);
  const keyId = Buffer.from('1234567890abcdef', 'hex');
  const pubPayload = Buffer.concat([Buffer.from('Ed', 'ascii'), keyId, rawPub]);
  const pubkeyBase64 = Buffer.from(`untrusted comment: test\n${pubPayload.toString('base64')}\n`, 'utf8').toString('base64');
  return { privateKey, keyId, pubkeyBase64 };
}

function signPayload(exeBytes: Buffer, privateKey: ReturnType<typeof generateKeyPairSync>['privateKey'], keyId: Buffer, trustedComment: string) {
  const digest = createHash('blake2b512').update(exeBytes).digest();
  const sigBytes = sign(null, digest, privateKey);
  const sigLine = Buffer.concat([Buffer.from('ED', 'ascii'), keyId, sigBytes]).toString('base64');
  const globalSig = sign(null, Buffer.concat([sigBytes, Buffer.from(trustedComment, 'utf8')]), privateKey).toString('base64');
  return `untrusted comment: sig\n${sigLine}\ntrusted comment: ${trustedComment}\n${globalSig}\n`;
}

describe('publish-release Minisign verification (S5)', () => {
  it('accepts valid Minisign signature with matching trusted comment global signature', () => {
    const { privateKey, keyId, pubkeyBase64 } = makeMinisignPair();
    const exe = Buffer.from('hitsoundbox-installer-bytes');
    const sigText = signPayload(exe, privateKey, keyId, 'timestamp:1700000000\tfile:setup.exe');
    expect(() => verifyUpdaterSignature(exe, sigText, pubkeyBase64)).not.toThrow();
  });

  it('rejects tampered trusted comment or invalid global signature', () => {
    const { privateKey, keyId, pubkeyBase64 } = makeMinisignPair();
    const exe = Buffer.from('hitsoundbox-installer-bytes');
    const sigText = signPayload(exe, privateKey, keyId, 'timestamp:1700000000\tfile:setup.exe');
    const tampered = sigText.replace('file:setup.exe', 'file:evil.exe');
    expect(() => verifyUpdaterSignature(exe, tampered, pubkeyBase64)).toThrow(/全局签名/);
  });
});

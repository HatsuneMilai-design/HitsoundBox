import { onTestFinished, describe, it, expect, vi } from 'vitest';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { execFile, execFileSync, spawnSync } from 'node:child_process';
import path from 'node:path';
import os from 'node:os';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { parseDesktopReleaseManifest } from '@/lib/releaseNotes';
// @ts-expect-error untyped mjs release script
import { verifyUpdaterSignature, parseArgs, releasePlan, selectInstaller, enforceAuthenticode } from '../scripts/publish-release.mjs';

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

it.each(['--notes', '--notes-file', '--admin-notes', '--admin-notes-file', '--exe'])(
  'rejects missing, blank and option-like values for %s', flag => {
    for (const args of [[flag], [flag, '  '], [flag, '--dry-run'], [flag + '='], [flag + '= --skip-build']]) {
      expect(() => parseArgs(args)).toThrow(flag);
    }
  },
);

it('routes each build to its own output and requires signing for a thumbprint or flag', () => {
  expect(parseArgs(['--exe=a=b.exe', '--notes', 'a=b', '--admin-notes=ok', '--require-authenticode']))
    .toMatchObject({ exe: 'a=b.exe', notes: 'a=b', adminNotes: 'ok', requireAuthenticode: true });
  const normal = releasePlan(parseArgs([]), '');
  const signed = releasePlan(parseArgs([]), ' ab ');
  expect(normal).toMatchObject({ buildArgs: ['build', '--', '--locked'], requireAuthenticode: false });
  expect(signed).toMatchObject({ buildArgs: ['release-windows'], requireAuthenticode: true, signingThumbprint: 'AB' });
  expect(releasePlan(parseArgs(['--require-authenticode']), '').requireAuthenticode).toBe(true);
  const dir = mkdtempSync(path.join(os.tmpdir(), 'hsb-candidates-'));
  try {
    const plain = path.join(dir, 'release/bundle/nsis/setup.exe');
    const target = path.join(dir, 'x86_64-pc-windows-msvc/release/bundle/nsis/setup.exe');
    for (const file of [target, plain]) {
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(file, '');
    }
    const pick = (plan: typeof normal) => selectInstaller(dir, 'setup.exe', plan);
    expect(pick(normal)).toBe(plain);
    expect(pick(signed)).toBe(target);
    expect(pick({ ...signed, skipBuild: true })).toBe(target);
    const custom = path.join(dir, 'custom.exe');
    expect(pick(releasePlan(parseArgs(['--skip-build', '--exe', custom]), 'AB'))).toBe(custom);
    expect(() => pick({ ...normal, skipBuild: true })).toThrow('--exe');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

it('enforces status, timestamp and certificate pin, warning only in optional mode', () => {
  const valid = { status: 'Valid', timestamped: true, thumbprint: 'ab' };
  const strict = releasePlan(parseArgs([]), 'AB');
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  try {
    for (const bad of [{ status: 'NotSigned' }, { timestamped: false }, { thumbprint: 'FF' }]) {
      expect(() => enforceAuthenticode({ ...valid, ...bad }, strict)).toThrow(/Authenticode/);
    }
    expect(() => enforceAuthenticode(valid, strict)).not.toThrow();
    expect(warn).not.toHaveBeenCalled();
    enforceAuthenticode({ status: 'Unknown' }, releasePlan(parseArgs([]), ''));
    expect(warn).toHaveBeenCalledOnce();
  } finally { warn.mockRestore(); }
});

function releaseFixture(root: string) {
  const desktop = path.join(root, 'desktop');
  const cloud = path.join(root, 'web/cloud');
  const script = path.join(desktop, 'scripts/publish-release.mjs');
  const target = path.join(root, 'target');
  const exe = path.join(target, 'release/bundle/nsis/HitsoundBox_1.0.0_x64-setup.exe');
  for (const dir of [cloud, path.dirname(script), path.dirname(exe), path.join(desktop, 'src-tauri')]) {
    mkdirSync(dir, { recursive: true });
  }
  copyFileSync(path.resolve('scripts/publish-release.mjs'), script);
  const { privateKey, keyId, pubkeyBase64 } = makeMinisignPair();
  const bytes = Buffer.from('signed');
  writeFileSync(exe + '.sig', signPayload(bytes, privateKey, keyId, 'test'));
  writeFileSync(exe, bytes);
  writeFileSync(path.join(desktop, 'package.json'), '{"version":"1.0.0"}');
  writeFileSync(path.join(desktop, 'src-tauri/Cargo.toml'), 'version = "1.0.0"');
  writeFileSync(path.join(desktop, 'src-tauri/tauri.conf.json'), JSON.stringify({
    productName: 'HitsoundBox', version: '1.0.0', plugins: { updater: { pubkey: pubkeyBase64 } },
  }));
  return { desktop, cloud, script, target, exe, bytes, privateKey, keyId };
}

it('uploads the verified snapshot once and fails closed on conflicts or lookup errors', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'hsb-publish-test-'));
  try {
    const { desktop, cloud, script, target, exe, bytes } = releaseFixture(root);
    writeFileSync(path.join(cloud, 'wrangler-run.cjs'), mockR2);
    // The release script and its builder run from different working directories.
    writeFileSync(path.join(desktop, 'scripts/run-tauri.mjs'), [
      "import path from 'node:path';",
      "if (path.resolve(process.env.CARGO_TARGET_DIR) !== process.env.EXPECT_TARGET) throw Error('wrong build target');",
    ].join('\n'));
    execFileSync(process.execPath, [script, '--dry-run'], { cwd: root, stdio: 'pipe',
      env: { ...process.env, CARGO_TARGET_DIR: 'target', EXPECT_TARGET: target, HSB_SIGNING_THUMBPRINT: '' } });
    const publish = (...flags: string[]) => {
      writeFileSync(exe, bytes);
      return execFileSync(process.execPath, [script, '--skip-build', ...flags], {
        cwd: desktop, stdio: 'pipe', env: { ...process.env, CARGO_TARGET_DIR: target,
          HSB_SIGNING_THUMBPRINT: '', SOURCE_FILE: exe, STORE: cloud, HSB_RELEASE_LOCK_DIR: path.join(root, 'locks') },
      });
    };
    publish();
    expect(readFileSync(exe, 'utf8')).toBe('changed');
    const r2Key = installerKey(bytes);
    const key = 'osl-sounds/' + r2Key;
    const latest = 'osl-sounds/releases/desktop/latest.json';
    const manifest = JSON.parse(readFileSync(path.join(cloud, latest), 'utf8'));
    expect(parseDesktopReleaseManifest(manifest)).toMatchObject({ filename: path.basename(key), r2Key, sha256: sha(bytes) });
    expect(readFileSync(path.join(cloud, key))).toEqual(bytes);
    expect(() => publish('--require-authenticode', '--exe', exe)).toThrow(/Authenticode/);
    publish();
    const puts = () => readFileSync(path.join(cloud, 'puts'), 'utf8').trim().split('\n');
    expect(puts()).toEqual([key, latest, latest]);
    writeFileSync(path.join(cloud, 'latest-offline'), '');
    expect(() => publish()).toThrow(/Latest lookup failed/);
    rmSync(path.join(cloud, 'latest-offline'));
    for (const other of ['differ', 'short']) {
      writeFileSync(path.join(cloud, key), other);
      expect(() => publish()).toThrow(/SHA-256/);
    }
    writeFileSync(path.join(cloud, 'offline'), '');
    expect(() => publish()).toThrow(/Network error/);
    expect(puts()).toEqual([key, latest, latest]);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 30_000);

const version = '1.0.0';
const prefix = `releases/desktop/v${version}`;
const sha = (data: string | Buffer) => createHash('sha256').update(data).digest('hex');
const installerKey = (data: string | Buffer) => `${prefix}/HitsoundBox_${version}_${sha(data).slice(0, 12)}_x64-setup.exe`;

const mockR2 = `
    const fs = require('node:fs');
    const path = require('node:path');
    const [, , , , op, key] = process.argv;
    const file = process.argv[process.argv.indexOf('--file') + 1];
    const { HOST, SCENARIO, STORE, LOCK_FILE, SOURCE_FILE } = process.env;
    process.chdir(STORE);
    const installer = key.endsWith('.exe');
    const wait = name => {
      const end = Date.now() + 10000;
      while (!fs.existsSync(name)) {
        if (Date.now() >= end) throw Error('timeout waiting for ' + name);
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
      }
    };
    if (SCENARIO === 'shared' && JSON.parse(fs.readFileSync(LOCK_FILE)).pid !== process.ppid) {
      throw Error('publisher did not acquire shared lock');
    }
    if (op === 'get') {
      if (SOURCE_FILE) fs.writeFileSync(SOURCE_FILE, 'changed');
      if (!installer && fs.existsSync('latest-offline')) { console.error('Latest lookup failed'); process.exit(1); }
      if (fs.existsSync('offline')) { console.error('Network error'); process.exit(1); }
      if (fs.existsSync(key)) fs.copyFileSync(key, file);
      else {
        if (installer && (SCENARIO === 'race' || SCENARIO === 'step8')) {
          fs.writeFileSync(HOST + '-get', '');
          wait(HOST === 'A' ? 'B-get' : 'A-get');
        }
        console.error('The specified key does not exist.');
        process.exit(1);
      }
    } else if (op === 'put') {
      if (installer && HOST === 'B' && SCENARIO === 'race') wait('A-put');
      if (installer && HOST === 'B' && SCENARIO === 'step8') wait('A-ready');
      if (!installer && HOST === 'A' && SCENARIO === 'step8') {
        // A already checked latest. Delay its PUT until B has published both objects.
        fs.writeFileSync('A-ready', '');
        wait('B-latest');
      }
      fs.mkdirSync(path.dirname(key), { recursive: true });
      fs.copyFileSync(file, key);
      fs.appendFileSync('puts', key + '\\n');
      fs.appendFileSync('writes', (installer ? 'exe' : 'latest') + HOST + ' ');
      if (installer && HOST === 'A' && SCENARIO === 'race') {
        fs.writeFileSync('A-put', '');
        wait('B-latest');
      }
      if (!installer) {
        const manifest = JSON.parse(fs.readFileSync(file));
        const remote = 'osl-sounds/' + manifest.r2Key;
        const digest = require('node:crypto').createHash('sha256').update(fs.readFileSync(remote)).digest('hex');
        if (digest !== manifest.sha256) throw Error('inconsistent latest');
        if (HOST === 'B') fs.writeFileSync('B-latest', '');
        if (SCENARIO === 'late') fs.writeFileSync(remote, 'B');
        if (SCENARIO === 'new-inode') {
          fs.renameSync(LOCK_FILE, LOCK_FILE + '.old');
          fs.copyFileSync(LOCK_FILE + '.old', LOCK_FILE);
        }
        if (SCENARIO === 'replaced') {
          const owner = JSON.parse(fs.readFileSync(LOCK_FILE));
          if (owner.pid !== process.ppid || !owner.startedAt || owner.r2Key !== manifest.r2Key ||
              owner.version !== manifest.version) throw Error('bad lock');
          fs.writeFileSync(LOCK_FILE, JSON.stringify({ ...owner, pid: ${process.pid} }));
        }
      }
    } else throw Error('unexpected operation');
`;

function raceFixture(root: string) {
  const checkouts = { A: releaseFixture(path.join(root, 'A')), B: releaseFixture(path.join(root, 'B')) };
  const lockDir = path.join(root, 'locks');
  mkdirSync(lockDir);
  const lock = path.join(lockDir, sha('osl-sounds:' + prefix) + '.lock');
  const object = (key: string) => path.join(root, 'osl-sounds', key);
  const latest = object('releases/desktop/latest.json');
  for (const { cloud } of Object.values(checkouts)) writeFileSync(path.join(cloud, 'wrangler-run.cjs'), mockR2);
  const run = (host: 'A' | 'B', scenario = '') => {
    const { script, privateKey, keyId } = checkouts[host];
    const file = path.join(root, host + '.exe');
    writeFileSync(file, host);
    writeFileSync(file + '.sig', signPayload(Buffer.from(host), privateKey, keyId, 'test'));
    return new Promise<string>((resolve) => {
      execFile(process.execPath, [script, '--skip-build', '--exe', file], {
        cwd: root, timeout: 20000,
        env: { ...process.env, HSB_SIGNING_THUMBPRINT: '', HOST: host, SCENARIO: scenario, LOCK_FILE: lock, STORE: root, SOURCE_FILE: '',
          HSB_RELEASE_LOCK_DIR: host === 'B' && ['race', 'step8'].includes(scenario) ? path.join(root, 'other') : lockDir },
      }, (error, _, stderr) => resolve(error ? stderr || error.message : 'ok'));
    });
  };
  const checkLatest = (host: string) => {
    const manifest = parseDesktopReleaseManifest(JSON.parse(readFileSync(latest, 'utf8')));
    expect(manifest).toMatchObject({ r2Key: installerKey(host), sha256: sha(host) });
    expect(sha(readFileSync(object(manifest!.r2Key)))).toBe(manifest!.sha256);
  };
  const writes = () => readFileSync(path.join(root, 'writes'), 'utf8').trim();
  return { lock, remote: object(installerKey('A')), latest, run, writes, checkLatest };
}

describe('concurrent installer publication', () => {
  it.each(['race', 'step8'])('keeps the manifest consistent across independent publishers (%s)', async scenario => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'hsb-race-'));
    onTestFinished(() => rmSync(root, { recursive: true, force: true }));
    const { run, writes, checkLatest } = raceFixture(root);
    const [a, b] = await Promise.all([run('A', scenario), run('B', scenario)]);
    expect(b).toBe('ok');
    if (scenario === 'race') {
      expect(a).toMatch(/已发布且 SHA-256 不同/);
      expect(writes()).toBe('exeA exeB latestB');
      checkLatest('B');
    } else {
      expect(a).toBe('ok');
      expect(writes()).toBe('exeA exeB latestB latestA');
      checkLatest('A');
    }
  }, 25000);

  it('serializes two checkout paths on one version lock before any conflicting upload', async () => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'hsb-shared-'));
    onTestFinished(() => rmSync(root, { recursive: true, force: true }));
    const { run, writes, checkLatest, lock } = raceFixture(root);
    const results = await Promise.all([run('A', 'shared'), run('B', 'shared')]);
    const winner = results[0] === 'ok' ? 'A' : 'B';
    expect(results).toContain('ok');
    expect(results.find(r => r !== 'ok')).toMatch(/已发布且 SHA-256 不同/);
    expect(writes()).toBe(`exe${winner} latest${winner}`);
    checkLatest(winner);
    expect(existsSync(lock)).toBe(false);
  }, 25000);

  it.each(['dead', 'corrupt'])('recovers an empty lock and a %s reaper', async kind => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'hsb-interrupted-'));
    onTestFinished(() => rmSync(root, { recursive: true, force: true }));
    const { lock, run, checkLatest } = raceFixture(root);
    const claim = lock + '.reap';
    const { pid } = spawnSync(process.execPath, ['-e', '']);
    writeFileSync(lock, '');
    writeFileSync(claim, kind === 'dead' ? JSON.stringify({ pid, startedAt: Date.now() }) : '{');
    const old = new Date(Date.now() - 3000);
    for (const file of [lock, claim]) utimesSync(file, old, old);
    expect(await run('A')).toBe('ok');
    expect(existsSync(lock)).toBe(false);
    expect(existsSync(claim)).toBe(false);
    checkLatest('A');
  }, 25000);

  it('fails loudly when the installer changes during latest upload', async () => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'hsb-late-'));
    onTestFinished(() => rmSync(root, { recursive: true, force: true }));
    const { lock, run } = raceFixture(root);
    expect(await run('A', 'late')).toMatch(/SHA-256/);
    expect(existsSync(lock)).toBe(false);
  }, 25000);

  it('leaves a live publisher’s lock intact and never writes either object', async () => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'hsb-live-'));
    onTestFinished(() => rmSync(root, { recursive: true, force: true }));
    const { lock, remote, latest, run } = raceFixture(root);
    const owner = JSON.stringify({ pid: process.pid, startedAt: Date.now(), version, r2Key: installerKey('A') });
    writeFileSync(lock, owner);
    expect(await run('A')).toMatch(/锁/);
    expect(readFileSync(lock, 'utf8')).toBe(owner);
    expect(existsSync(remote)).toBe(false);
    expect(existsSync(latest)).toBe(false);
  }, 25000);

  it('preserves a replacement lock with identical owner bytes but a different inode', async () => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'hsb-inode-'));
    onTestFinished(() => rmSync(root, { recursive: true, force: true }));
    const { lock, run } = raceFixture(root);
    expect(await run('A', 'new-inode')).toBe('ok');
    expect(readFileSync(lock)).toEqual(readFileSync(lock + '.old'));
  }, 25000);

  it('preserves a replacement owner during cleanup', async () => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'hsb-replaced-'));
    onTestFinished(() => rmSync(root, { recursive: true, force: true }));
    const { lock, run } = raceFixture(root);
    expect(await run('A', 'replaced')).toBe('ok');
    expect(JSON.parse(readFileSync(lock, 'utf8')).pid).toBe(process.pid);
  }, 25000);

  it('recovers a dead PID lock and cleans up after publishing', async () => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'hsb-stale-'));
    onTestFinished(() => rmSync(root, { recursive: true, force: true }));
    const { lock, remote, run } = raceFixture(root);
    const { pid } = spawnSync(process.execPath, ['-e', '']);
    writeFileSync(lock, JSON.stringify({ pid, startedAt: Date.now(), version, r2Key: installerKey('A') }));
    expect(await run('A')).toBe('ok');
    expect(readFileSync(remote, 'utf8')).toBe('A');
    expect(existsSync(lock)).toBe(false);
  }, 25000);
});

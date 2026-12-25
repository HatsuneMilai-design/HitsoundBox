import { copyFileSync, readFileSync, symlinkSync, mkdtempSync, mkdirSync, rmSync, writeFileSync, utimesSync } from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import { execFile, execFileSync } from 'node:child_process';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { unzipSync } from 'fflate';
import { afterEach, expect, it } from 'vitest';
// @ts-expect-error Plain Node ESM release script
import { assertNotDowngrade, buildFrontendOtaManifest, compareBundleVersions, packDistToZip, parseArgs, publishLatestManifest } from '../scripts/publish-frontend-ota.mjs';

const versions = { bundleVersion: 'a+1', minShellVersion: '1.1.0', builtForShellVersion: '1.2.0' };
const dirs: string[] = [];
function directory() {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'ota-test-'));
  dirs.push(dir);
  return dir;
}
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

it('packs the same bytes regardless of mtimes and preserves relative POSIX asset paths', () => {
  const dir = directory();
  mkdirSync(path.join(dir, 'assets'));
  writeFileSync(path.join(dir, 'assets', 'a.js'), 'chunk');
  expect(() => packDistToZip(dir, versions)).toThrow();
  writeFileSync(path.join(dir, 'index.html'), 'page');
  const zip = packDistToZip(dir, versions);
  utimesSync(path.join(dir, 'index.html'), new Date(0), new Date(0));
  expect(packDistToZip(dir, versions)).toEqual(zip);
  expect(Object.keys(unzipSync(zip)).sort()).toEqual(['.hsb-ota-manifest.json', 'assets/a.js', 'index.html']);
  expect(JSON.parse(Buffer.from(unzipSync(zip)['.hsb-ota-manifest.json']).toString())).toEqual({
    kind: 'frontend-ota',
    ...versions,
  });
  writeFileSync(path.join(dir, '.hsb-ota-manifest.json'), 'spoof');
  expect(() => packDistToZip(dir, versions)).toThrow(/manifest/);
  const manifest = buildFrontendOtaManifest({ bundleVersion: 'a+1', minShellVersion: '1.1.0',
    notes: 'public', adminNotes: 'internal', zip, signature: 'sig' });
  expect(manifest.size).toBe(zip.length);
  expect(manifest.sha256).toBe(createHash('sha256').update(zip).digest('hex'));
  expect(manifest.filename).toMatch(/^HitsoundBox-frontend_[\w.-]+\.zip$/);
  expect(manifest.r2Key).toBe('releases/desktop/frontend/va+1/' + manifest.filename);
});

it('validates version arguments and reads text files for both note channels', () => {
  const file = path.join(directory(), 'notes.txt');
  writeFileSync(file, 'notes');
  expect(parseArgs(['--bundle-version=a+1','--min-shell','1.1.0','--notes-file',file,
    '--admin-notes-file',file,'--skip-build','--dry-run'])).toMatchObject({
    notes:'notes',adminNotes:'notes',bundleVersion:'a+1',minShellVersion:'1.1.0',dryRun:true,skipBuild:true,
  });
  expect(() => parseArgs(['--bundle-version','../test','--min-shell=1.0.0'])).toThrow();
  expect(() => parseArgs(['--bundle-version','a','--min-shell','bad'])).toThrow();
});

it('defaults both shell versions to the native config and validates each override', () => {
  const { version } = JSON.parse(readFileSync('src-tauri/tauri.conf.json', 'utf8'));
  const args = ['--bundle-version', 'a'];
  expect(parseArgs(args)).toMatchObject({ minShellVersion: version, builtForShellVersion: version });
  const versions = { minShellVersion: '0.1.0-rc.1+win.2', builtForShellVersion: '1.2.0+win' };
  expect(parseArgs([...args, '--min-shell', versions.minShellVersion, '--built-for-shell', versions.builtForShellVersion])).toMatchObject(versions);
  expect(buildFrontendOtaManifest({ bundleVersion: 'a', ...versions, zip: Buffer.from('x'), signature: 'sig' })).toMatchObject(versions);
  for (const flag of ['--min-shell', '--built-for-shell']) {
    for (const value of ['01.2.3', '1.02.0', '1.0.00', '1.0', '1.0.0-rc..2', '1.0.0+']) {
      expect(() => parseArgs([...args, flag, value])).toThrow(flag);
    }
  }
});

it('requires local entrypoint assets in the packed file list, ignoring query, fragment and external URLs', () => {
  const dir = directory();
  mkdirSync(path.join(dir, 'assets'));
  writeFileSync(path.join(dir, 'index.html'), [
    '<script type="module" src="/assets/main.js?hash=1"></script>',
    "<link rel='stylesheet' href='/assets/theme.css#dark'>",
    '<link rel=modulepreload href=/assets/vendor.js>',
    '<script src="https://cdn.example/assets/remote.js"></script>',
  ].join('\n'));
  for (const name of ['main.js', 'theme.css', 'vendor.js']) {
    expect(() => packDistToZip(dir, versions)).toThrow(name);
    writeFileSync(path.join(dir, 'assets', name), name);
  }
  expect(Object.keys(unzipSync(packDistToZip(dir, versions)))).toContain('assets/vendor.js');
});

it('dry-runs offline and refuses to overwrite versioned bytes on a signed publication retry', () => {
  const fixture = directory();
  const root = path.join(fixture, 'desktop');
  mkdirSync(root);
  for (const sub of ['scripts', 'dist', 'src-tauri']) mkdirSync(path.join(root, sub));
  for (const script of ['publish-frontend-ota.mjs', 'publish-release.mjs']) {
    copyFileSync(path.resolve('scripts', script), path.join(root, 'scripts', script));
  }
  symlinkSync(path.resolve('node_modules'), path.join(root, 'node_modules'), 'junction');
  writeFileSync(path.join(root, 'dist/index.html'), 'test build');
  const key = path.join(root, 'fixture.key');
  execFileSync(process.execPath, [path.resolve('node_modules/@tauri-apps/cli/tauri.js'), 'signer', 'generate',
    '--ci', '--password', 'fixture', '--write-keys', key], { stdio: 'ignore' });
  writeFileSync(path.join(root, 'src-tauri/tauri.conf.json'), JSON.stringify({
    version: '2.3.4',
    plugins: { updater: { pubkey: readFileSync(key + '.pub', 'utf8').trim() } },
  }));
  const publishRaw = (version: string, ...flags: string[]) => execFileSync(process.execPath,
    ['scripts/publish-frontend-ota.mjs', '--bundle-version', version, '--skip-build', ...flags],
    { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env,
      CLOUDFLARE_API_TOKEN: '', CLOUDFLARE_ACCOUNT_ID: '',
      TAURI_SIGNING_PRIVATE_KEY: readFileSync(key, 'utf8').trim(), TAURI_SIGNING_PRIVATE_KEY_PASSWORD: 'fixture' } });
  const publish = (version: string, ...flags: string[]) => publishRaw(version, '--allow-unsafe-wrangler-fallback', ...flags);
  expect(publishRaw('demo', '--dry-run')).toContain('dry-run 验签通过');
  expect(() => publishRaw('demo')).toThrow(/CLOUDFLARE_API_TOKEN/);
  const cloud = path.join(fixture, 'web/cloud');
  mkdirSync(cloud, { recursive: true });
  writeFileSync(path.join(cloud, 'wrangler-run.cjs'), [
    "const fs = require('node:fs'), path = require('node:path');",
    "const [, , , , op, key] = process.argv;",
    "const file = process.argv[process.argv.indexOf('--file') + 1];",
    "if (op === 'get' && fs.existsSync('offline')) { console.error('Network error'); process.exit(1); }",
    "if (op === 'get' && !fs.existsSync(key)) { console.error('The specified key does not exist.'); process.exit(1); }",
    "if (op === 'get') fs.copyFileSync(key, file);",
    "else if (op === 'put') { fs.mkdirSync(path.dirname(key), {recursive:true}); fs.copyFileSync(file, key); fs.appendFileSync('puts', key + '\\n'); }",
    "else process.exit(2);",
  ].join('\n'));
  const latest = () => JSON.parse(readFileSync(path.join(cloud, 'osl-sounds/releases/desktop/frontend/latest.json'), 'utf8'));
  publish('demo');
  expect(latest()).toMatchObject({ bundleVersion: 'demo', minShellVersion: '2.3.4', builtForShellVersion: '2.3.4' });
  const demo = latest();
  const signed = unzipSync(readFileSync(path.join(cloud, 'osl-sounds', demo.r2Key)));
  expect(JSON.parse(Buffer.from(signed['.hsb-ota-manifest.json']).toString())).toEqual({
    kind: 'frontend-ota', bundleVersion: 'demo', minShellVersion: '2.3.4', builtForShellVersion: '2.3.4',
  });
  expect(Buffer.from(demo.signature, 'base64').toString().split('\n')[2]).toContain('\tversion:demo');
  publish('demo');
  expect(readFileSync(path.join(cloud, 'puts'), 'utf8').split('\n').filter(line => line.endsWith('.zip'))).toHaveLength(1);
  publish('other');
  writeFileSync(path.join(root, 'dist/index.html'), 'different bytes');
  expect(() => publish('demo')).toThrow(/SHA-256/);
  expect(latest().bundleVersion).toBe('other');
  expect(createHash('sha256').update(readFileSync(path.join(cloud, 'osl-sounds', demo.r2Key))).digest('hex')).toBe(demo.sha256);
  writeFileSync(path.join(cloud, 'offline'), '');
  const before = readFileSync(path.join(cloud, 'puts'), 'utf8');
  expect(() => publish('next')).toThrow();
  expect(readFileSync(path.join(cloud, 'puts'), 'utf8')).toBe(before);
}, 30_000);

it('produces a downloadable filename for a valid bundle version ending in a dot', () => {
  const manifest = buildFrontendOtaManifest({bundleVersion: 'preview.', minShellVersion: '1.1.0',
    zip: Buffer.from('archive'), signature: 'fixture'});
  expect(manifest.filename).not.toContain('..');
  expect(manifest.r2Key).toContain('/vpreview./');
});

it('rejects builtForShellVersion lower than minShellVersion and blocks bundle downgrades', () => {
  expect(() =>
    parseArgs(['--bundle-version', 'web-20261225.1', '--min-shell', '2.0.0', '--built-for-shell', '1.9.9']),
  ).toThrow(/--built-for-shell/);
  expect(() =>
    buildFrontendOtaManifest({
      bundleVersion: 'web-20261225.1',
      minShellVersion: '2.0.0',
      builtForShellVersion: '1.9.9',
      zip: Buffer.from('x'),
      signature: 'sig',
    }),
  ).toThrow(/--built-for-shell/);

  expect(() =>
    assertNotDowngrade(
      { bundleVersion: 'web-20261225.10', sha256: 'a'.repeat(64) },
      { bundleVersion: 'web-20261225.2', sha256: 'b'.repeat(64) },
    ),
  ).toThrow(/降级/);

  expect(() =>
    assertNotDowngrade(
      { bundleVersion: 'web-20261225.10', sha256: 'a'.repeat(64) },
      { bundleVersion: 'web-20261225.10', sha256: 'b'.repeat(64) },
    ),
  ).toThrow(/SHA-256/);

  // Idempotent retry with identical SHA-256 is permitted
  expect(() =>
    assertNotDowngrade(
      { bundleVersion: 'web-20261225.10', sha256: 'a'.repeat(64) },
      { bundleVersion: 'web-20261225.10', sha256: 'a'.repeat(64) },
    ),
  ).not.toThrow();
});

it('matches Rust natural bundle version ordering for leading zeros, suffixes, and equivalent versions', () => {
  expect(compareBundleVersions('web-001', 'web-1a')).toBeLessThan(0);
  expect(compareBundleVersions('web-1a', 'web-001')).toBeGreaterThan(0);
  expect(compareBundleVersions('web-001', 'web-01a')).toBeLessThan(0);
  expect(compareBundleVersions('web-01a', 'web-001')).toBeGreaterThan(0);
  expect(compareBundleVersions('web-001', 'web-1')).toBe(0);
  expect(compareBundleVersions('2026.12.25-1', '2026.12.25-10')).toBeLessThan(0);
  expect(compareBundleVersions('2026.12.25-10', '2026.12.25-1')).toBeGreaterThan(0);

  // web-001 -> web-1a is a valid upgrade matching Rust
  expect(() =>
    assertNotDowngrade(
      { bundleVersion: 'web-001', sha256: 'a'.repeat(64) },
      { bundleVersion: 'web-1a', sha256: 'b'.repeat(64) },
    ),
  ).not.toThrow();

  // web-1a -> web-001 is a downgrade matching Rust
  expect(() =>
    assertNotDowngrade(
      { bundleVersion: 'web-1a', sha256: 'a'.repeat(64) },
      { bundleVersion: 'web-001', sha256: 'b'.repeat(64) },
    ),
  ).toThrow(/降级/);

  // Equivalent different strings (web-001 vs web-1) are rejected even with identical SHA-256
  expect(() =>
    assertNotDowngrade(
      { bundleVersion: 'web-001', sha256: 'a'.repeat(64) },
      { bundleVersion: 'web-1', sha256: 'a'.repeat(64) },
    ),
  ).toThrow(/等价|重复/);
});

it('prevents concurrent older OTA publish from overwriting a newer latest.json via R2 ETag If-Match CAS', async () => {
  const fixture = directory();
  const root = path.join(fixture, 'desktop');
  mkdirSync(root);
  for (const sub of ['scripts', 'dist', 'src-tauri']) mkdirSync(path.join(root, sub));
  for (const script of ['publish-frontend-ota.mjs', 'publish-release.mjs']) {
    copyFileSync(path.resolve('scripts', script), path.join(root, 'scripts', script));
  }
  symlinkSync(path.resolve('node_modules'), path.join(root, 'node_modules'), 'junction');
  writeFileSync(path.join(root, 'dist/index.html'), '<html><head></head><body>ota</body></html>');
  const key = path.join(root, 'fixture.key');
  execFileSync(process.execPath, [path.resolve('node_modules/@tauri-apps/cli/tauri.js'), 'signer', 'generate',
    '--ci', '--password', 'fixture', '--write-keys', key], { stdio: 'ignore' });
  writeFileSync(path.join(root, 'src-tauri/tauri.conf.json'), JSON.stringify({
    version: '2.3.4',
    plugins: { updater: { pubkey: readFileSync(key + '.pub', 'utf8').trim() } },
  }));

  const objects = new Map<string, { body: Buffer; etag: string }>();
  const latestKey = 'releases/desktop/frontend/latest.json';
  const seedLatest = Buffer.from(JSON.stringify({
    bundleVersion: 'web-20261225.1',
    minShellVersion: '2.3.4',
    builtForShellVersion: '2.3.4',
    sha256: '1'.repeat(64),
  }) + '\n', 'utf8');
  objects.set(latestKey, { body: seedLatest, etag: '"etag-v1"' });

  let v2PutArrivedResolve!: () => void;
  const v2PutArrived = new Promise<void>((r) => { v2PutArrivedResolve = r; });
  let v3WriteDone!: () => void;
  const v3HasWritten = new Promise<void>((r) => { v3WriteDone = r; });
  let preconditionFailures = 0;
  let etagSeq = 1;

  const server = http.createServer(async (req, res) => {
    const match = /^\/accounts\/([^/]+)\/r2\/buckets\/([^/]+)\/objects\/(.+)$/.exec(req.url ?? '');
    if (!match || req.headers.authorization !== 'Bearer test-token') {
      res.writeHead(401).end('unauthorized');
      return;
    }
    const objectKey = match[3].split('/').map((seg) => decodeURIComponent(seg)).join('/');
    if (req.method === 'GET') {
      const entry = objects.get(objectKey);
      if (!entry) {
        res.writeHead(404).end('not found');
        return;
      }
      res.writeHead(200, { ETag: entry.etag, 'Content-Type': 'application/octet-stream' }).end(entry.body);
      return;
    }
    if (req.method === 'PUT') {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(Buffer.from(chunk));
      const body = Buffer.concat(chunks);
      if (objectKey === latestKey) {
        const parsed = JSON.parse(body.toString('utf8'));
        if (parsed.bundleVersion === 'web-20261225.2') {
          v2PutArrivedResolve();
          await v3HasWritten;
        } else if (parsed.bundleVersion === 'web-20261225.3') {
          await v2PutArrived;
        }
      }
      const existing = objects.get(objectKey);
      const ifMatch = req.headers['if-match'];
      const ifNoneMatch = req.headers['if-none-match'];
      if (ifMatch !== undefined && (!existing || existing.etag !== ifMatch)) {
        preconditionFailures++;
        res.writeHead(412).end('Precondition Failed');
        return;
      }
      if (ifNoneMatch === '*' && existing) {
        preconditionFailures++;
        res.writeHead(412).end('Precondition Failed');
        return;
      }
      const nextEtag = `"etag-${++etagSeq}"`;
      objects.set(objectKey, { body, etag: nextEtag });
      if (objectKey === latestKey && JSON.parse(body.toString('utf8')).bundleVersion === 'web-20261225.3') {
        v3WriteDone();
      }
      res.writeHead(200, { ETag: nextEtag }).end('ok');
      return;
    }
    res.writeHead(405).end();
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address() as { port: number };
  const apiBase = `http://127.0.0.1:${address.port}`;
  const privKey = readFileSync(key, 'utf8').trim();
  const runPublish = (bundleVersion: string, lockDir: string) =>
    new Promise<{ ok: boolean; output: string }>((resolve) => {
      execFile(
        process.execPath,
        ['scripts/publish-frontend-ota.mjs', '--bundle-version', bundleVersion, '--skip-build'],
        {
          cwd: root,
          timeout: 20_000,
          env: {
            ...process.env,
            TAURI_SIGNING_PRIVATE_KEY: privKey,
            TAURI_SIGNING_PRIVATE_KEY_PASSWORD: 'fixture',
            CLOUDFLARE_API_TOKEN: 'test-token',
            CLOUDFLARE_ACCOUNT_ID: 'acc-test',
            HSB_R2_API_BASE: apiBase,
            HSB_RELEASE_LOCK_DIR: lockDir,
          },
        },
        (error, stdout, stderr) => resolve({ ok: !error, output: error ? stderr || error.message : stdout }),
      );
    });

  try {
    // Two independent machines (distinct lock dirs) race to publish v2 and v3 against v1.
    const [resV2, resV3] = await Promise.all([
      runPublish('web-20261225.2', path.join(fixture, 'lock-a')),
      runPublish('web-20261225.3', path.join(fixture, 'lock-b')),
    ]);
    expect(resV3.ok, resV3.output).toBe(true);
    expect(resV2.ok).toBe(false);
    expect(resV2.output).toMatch(/降级/);
    expect(preconditionFailures).toBeGreaterThanOrEqual(1);
    const finalLatest = JSON.parse(objects.get(latestKey)!.body.toString('utf8'));
    expect(finalLatest.bundleVersion).toBe('web-20261225.3');
  } finally {
    server.close();
  }
}, 30_000);

it('retries conditional latest.json write when an older version wins first and rejects when a newer version creates latest.json first', async () => {
  // Case 1: v3 starts against v1, v2 commits first -> v3 gets 412, re-reads v2, retries with v2 ETag and succeeds.
  let remote: { body: Buffer; etag: string } | null = {
    body: Buffer.from(JSON.stringify({ bundleVersion: 'web-20261225.1', sha256: '1'.repeat(64) })),
    etag: '"e1"',
  };
  let putCalls = 0;
  const v3 = { bundleVersion: 'web-20261225.3', sha256: '3'.repeat(64) };
  await publishLatestManifest({
    manifest: v3,
    readLatest: async () =>
      remote
        ? { exists: true, body: remote.body, etag: remote.etag, requireEtag: true }
        : { exists: false, body: null, etag: null, requireEtag: true },
    putLatest: async ({ body, expectedEtag }: { body: Buffer; expectedEtag: string | null }) => {
      putCalls++;
      if (putCalls === 1) {
        expect(expectedEtag).toBe('"e1"');
        // Concurrent v2 slips in before v3's first PUT
        remote = {
          body: Buffer.from(JSON.stringify({ bundleVersion: 'web-20261225.2', sha256: '2'.repeat(64) })),
          etag: '"e2"',
        };
        return { ok: false, preconditionFailed: true, etag: null };
      }
      expect(expectedEtag).toBe('"e2"');
      remote = { body, etag: '"e3"' };
      return { ok: true, preconditionFailed: false, etag: '"e3"' };
    },
  });
  expect(putCalls).toBe(2);
  expect(JSON.parse(remote!.body.toString('utf8')).bundleVersion).toBe('web-20261225.3');

  // Case 2: First-ever publish (latest.json absent -> If-None-Match: *): v3 creates first, v2 gets 412 and aborts as downgrade.
  remote = null;
  let initialPutCalls = 0;
  const v2 = { bundleVersion: 'web-20261225.2', sha256: '2'.repeat(64) };
  await expect(
    publishLatestManifest({
      manifest: v2,
      readLatest: async () =>
        remote
          ? { exists: true, body: remote.body, etag: remote.etag, requireEtag: true }
          : { exists: false, body: null, etag: null, requireEtag: true },
      putLatest: async ({ expectedEtag }: { body: Buffer; expectedEtag: string | null }) => {
        initialPutCalls++;
        expect(expectedEtag).toBeNull();
        remote = {
          body: Buffer.from(JSON.stringify(v3)),
          etag: '"e3"',
        };
        return { ok: false, preconditionFailed: true, etag: null };
      },
    }),
  ).rejects.toThrow(/降级/);
  expect(initialPutCalls).toBe(1);
  expect(JSON.parse(remote!.body.toString('utf8')).bundleVersion).toBe('web-20261225.3');
});

it('packDistToZip writes bootTokenProtocol=1 only when index.html declares it and parseArgs supports explicit unsafe wrangler fallback flag', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'hsb-ota-proto-'));
  try {
    // Legacy dist (--skip-build on HEAD without declaration) must NOT be mislabeled as protocol 1.
    writeFileSync(path.join(dir, 'index.html'), '<html><head></head><body>legacy</body></html>');
    const legacyZip = packDistToZip(dir, {
      bundleVersion: 'web-20261225.9',
      minShellVersion: '2026.12.20',
      builtForShellVersion: '2026.12.20',
    });
    const legacyEmbedded = JSON.parse(
      Buffer.from(unzipSync(new Uint8Array(legacyZip))['.hsb-ota-manifest.json']!).toString('utf8'),
    );
    expect(legacyEmbedded.bootTokenProtocol).toBeUndefined();

    // Modern dist declaring hsb-ota-boot-token-protocol=1 embeds bootTokenProtocol=1.
    writeFileSync(
      path.join(dir, 'index.html'),
      '<html><head><meta content="1" name="hsb-ota-boot-token-protocol" /></head><body>ok</body></html>',
    );
    const zip = packDistToZip(dir, {
      bundleVersion: 'web-20261225.9',
      minShellVersion: '2026.12.20',
      builtForShellVersion: '2026.12.20',
    });
    const entries = unzipSync(new Uint8Array(zip));
    const embedded = JSON.parse(Buffer.from(entries['.hsb-ota-manifest.json']!).toString('utf8'));
    expect(embedded.bootTokenProtocol).toBe(1);

    // Invalid protocol declaration is rejected loudly.
    writeFileSync(
      path.join(dir, 'index.html'),
      '<html><head><meta name="hsb-ota-boot-token-protocol" content="99" /></head><body>bad</body></html>',
    );
    expect(() =>
      packDistToZip(dir, {
        bundleVersion: 'web-20261225.9',
        minShellVersion: '2026.12.20',
        builtForShellVersion: '2026.12.20',
      }),
    ).toThrow(/hsb-ota-boot-token-protocol/);

    // Real desktop/index.html declares bootTokenProtocol=1.
    const realIndexHtml = readFileSync(path.resolve('index.html'), 'utf8');
    expect(realIndexHtml).toMatch(/name="hsb-ota-boot-token-protocol"\s+content="1"/);

    const defArgs = parseArgs(['--bundle-version', 'web-20261225.9', '--min-shell', '2026.12.20']);
    expect(defArgs.allowUnsafeWranglerFallback).toBe(false);
    const unsafeArgs = parseArgs([
      '--bundle-version',
      'web-20261225.9',
      '--min-shell',
      '2026.12.20',
      '--allow-unsafe-wrangler-fallback',
    ]);
    expect(unsafeArgs.allowUnsafeWranglerFallback).toBe(true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

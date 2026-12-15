import { copyFileSync, readFileSync, symlinkSync, mkdtempSync, mkdirSync, rmSync, writeFileSync, utimesSync } from 'node:fs';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { unzipSync } from 'fflate';
import { afterEach, expect, it } from 'vitest';
// @ts-expect-error Plain Node ESM release script
import { buildFrontendOtaManifest, packDistToZip, parseArgs } from '../scripts/publish-frontend-ota.mjs';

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
  expect(JSON.parse(Buffer.from(unzipSync(zip)['.hsb-ota-manifest.json']).toString())).toEqual({ kind: 'frontend-ota', ...versions });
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
  const publish = (version: string, ...flags: string[]) => execFileSync(process.execPath,
    ['scripts/publish-frontend-ota.mjs', '--bundle-version', version, '--skip-build', ...flags],
    { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env,
      TAURI_SIGNING_PRIVATE_KEY: readFileSync(key, 'utf8').trim(), TAURI_SIGNING_PRIVATE_KEY_PASSWORD: 'fixture' } });
  expect(publish('demo', '--dry-run')).toContain('dry-run 验签通过');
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

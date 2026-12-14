import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { OFFICIAL_STABLE_SOUNDS, STABLE_BASE_URL } from '../src/lib/officialStable';
import {
  PRODUCTION_PUBLIC_FILES,
  assertNoUnregisteredPublicAssets,
  assertProductionFrontend,
  assertProductionWorker,
  copyProductionPublicAssets,
  findUnregisteredPublicFiles,
} from '../scripts/productionArtifacts.mjs';

const dirs: string[] = [];
let fullBuild: string | undefined;
const originals = new Map<string, Buffer | null>();
function remember(dir: string, filename: string) {
  if (dir === fullBuild && !originals.has(filename)) originals.set(filename, existsSync(filename) ? readFileSync(filename) : null);
}
function temp() {
  const dir = mkdtempSync(path.join(tmpdir(), 'osl-production-'));
  dirs.push(dir);
  return dir;
}
function put(dir: string, rel: string, content = 'formal asset') {
  const target = path.join(dir, rel);
  remember(dir, target);
  mkdirSync(path.dirname(target), { recursive: true });
  writeFileSync(target, content);
}
function frontend() {
  if (fullBuild) return fullBuild;
  const dir = mkdtempSync(path.join(tmpdir(), 'osl-complete-build-'));
  for (const rel of PRODUCTION_PUBLIC_FILES) put(dir, rel);
  put(dir, 'index.html', '<html><script type="module" src="/assets/index-valid.js"></script></html>');
  put(dir, '_headers', '/*\n X-Content-Type-Options: nosniff');
  put(dir, 'assets/index-valid.js', 'export const formal = true;');
  fullBuild = dir;
  return dir;
}
afterAll(() => { if (fullBuild) rmSync(fullBuild, { recursive: true, force: true }); }, 60_000);
afterEach(() => {
  for (const [filename, original] of originals) {
    if (original === null) rmSync(filename, { force: true });
    else writeFileSync(filename, original);
  }
  originals.clear();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

// Each real-filesystem fixture contains the complete public asset tree (thousands of files).
describe('production asset boundary', { timeout: 60_000 }, () => {
  it('finds unregistered public files while allowing known development-only entries', () => {
    const source = temp();
    put(source, PRODUCTION_PUBLIC_FILES[0]);
    put(source, 'tmp-phase9/test.osu');
    put(source, 'audio-probe.html');
    expect(findUnregisteredPublicFiles(source)).toEqual([]);
    expect(() => assertNoUnregisteredPublicAssets(source)).not.toThrow();

    put(source, 'samples/drums/unregistered.wav');
    expect(findUnregisteredPublicFiles(source)).toEqual(['samples/drums/unregistered.wav']);
    expect(() => assertNoUnregisteredPublicAssets(source)).toThrow(
      /unregistered public assets.*samples\/drums\/unregistered\.wav/i,
    );
  });

  it('wires the public registration check into the frontend guard', () => {
    const source = temp();
    put(source, PRODUCTION_PUBLIC_FILES[0]);
    put(source, 'samples/drums/unregistered.wav');
    expect(() => assertProductionFrontend(temp(), source)).toThrow(/unregistered public assets.*unregistered\.wav/i);
  });

  it('explicit approved sounds exactly match the formal official library', () => {
    expect(PRODUCTION_PUBLIC_FILES.filter((rel: string) => rel.startsWith('samples/official/')).sort()).toEqual(
      OFFICIAL_STABLE_SOUNDS.map(sound => `${STABLE_BASE_URL.slice(1)}/${sound.path}`).sort(),
    );
  });

  it('copies only formal files, including when unregistered tests hide in formal folders', () => {
    const source = frontend();
    const target = temp();
    const tests = ['test.osz', 'probe.html', 'fonts/demo.bin', 'samples/official/v2/normal/fixture.wav', 'tmp-phase9/test.osu', 'samples/drums/unregistered.wav', 'samples/drums/black-pearl/probe.wav', 'samples/drums/BLACK_PEARL.zip', 'samples/instruments/unregistered.wav', 'samples/instruments/upright-kw/probe.wav', 'samples/instruments/source.zip'];
    for (const rel of tests) put(source, rel);
    copyProductionPublicAssets(source, target);
    for (const rel of PRODUCTION_PUBLIC_FILES) expect(existsSync(path.join(target, rel))).toBe(true);
    for (const rel of tests) expect(existsSync(path.join(target, rel))).toBe(false);
    // Local public remains intact. Thousands of explicitly registered samples are copied on disk.
    for (const rel of tests) expect(existsSync(path.join(source, rel))).toBe(true);
  }, 90_000);

  it('fails the build if a formal asset is missing', () => {
    expect(() => copyProductionPublicAssets(temp(), temp())).toThrow(/missing/i);
  });

  it('rejects unexpected files at release, rather than uploading them', () => {
    const dir = frontend();
    expect(() => assertProductionFrontend(dir)).not.toThrow();
    put(dir, 'samples/official/v2/normal/test.wav');
    expect(() => assertProductionFrontend(dir)).toThrow(/test\.wav/);
  });

  it.each(['tmp-phase9/test.osz', 'audio-probe.html', 'assets/debug.js.map', 'ui-audit/result.json'])(
    'rejects a contaminated release containing %s', (rel) => {
      const dir = frontend();
      put(dir, rel);
      expect(() => assertProductionFrontend(dir)).toThrow();
    },
  );

  it.each(['/tmp-phase9/', 'dev.fixture-list', 'local-audio-input', '演示节拍器 120 BPM', '__osuAudioDebug', '__osuClockDebug', 'recentScheduled'])(
    'rejects development code sentinel %s in an otherwise valid JS bundle', (marker) => {
      const dir = frontend();
      put(dir, 'assets/EditorView-test.js', `console.log(${JSON.stringify(marker)})`);
      expect(() => assertProductionFrontend(dir)).toThrow(/development code/i);
    },
  );

  it('requires a complete formal build', () => {
    const dir = frontend();
    remember(dir, path.join(dir, 'index.html'));
    rmSync(path.join(dir, 'index.html'));
    expect(() => assertProductionFrontend(dir)).toThrow(/missing/i);
  });

  it('rejects a manually added script even when it has no known development marker', () => {
    const dir = frontend();
    put(dir, 'assets/local-profiler.js', 'console.log("local measurements")');
    expect(() => assertProductionFrontend(dir)).toThrow(/unreferenced/i);
  });

  it('keeps relative imports and Vite root-relative preload dependencies', () => {
    const dir = frontend();
    put(dir, 'assets/index-valid.js', 'import "./lazy-valid.js"; const deps = ["assets/lazy-valid.css"]; export { deps };');
    put(dir, 'assets/lazy-valid.js', 'export const formal = true;');
    put(dir, 'assets/lazy-valid.css', 'body { color: white; }');
    expect(() => assertProductionFrontend(dir)).not.toThrow();
  });
});

describe('production worker boundary', () => {
  it('accepts formal code and rejects a locally enabled fake-login bundle', () => {
    const worker = path.join(temp(), 'worker.mjs');
    writeFileSync(worker, 'export default {fetch() { return new Response("ok"); }}');
    expect(() => assertProductionWorker(worker)).not.toThrow();
    writeFileSync(worker, 'if (env.OSU_MOCK_AUTH) apiAuthMock(request);');
    expect(() => assertProductionWorker(worker)).toThrow(/development code/i);
  });
});

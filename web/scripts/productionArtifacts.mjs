// Production public assets are opt-in. Files left in public/ for local probes
// and fixtures are never copied just because their filename looks harmless.
import { copyFileSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// 每条鼓组采样逐文件登记，仍不允许复制同目录下未登记的ZIP、探针或脚本。
const drumCatalog = JSON.parse(readFileSync(new URL('../public/samples/drums/catalog.json', import.meta.url), 'utf8'));
export const PRODUCTION_DRUM_FILES = Object.freeze([
  'samples/drums/catalog.json', 'samples/drums/SOURCES.txt', 'samples/drums/cc-by-sa-3.0.txt', 'samples/drums/cc0-1.0.txt',
  ...drumCatalog.packs.flatMap(pack => pack.samples.map(sample => `samples/drums/${pack.id}/${sample.file}`)),
]);
const instrumentCatalog = JSON.parse(readFileSync(new URL('../public/samples/instruments/catalog.json', import.meta.url), 'utf8'));
export const PRODUCTION_INSTRUMENT_FILES = Object.freeze([
  'samples/instruments/catalog.json', 'samples/instruments/SOURCES.txt',
  ...instrumentCatalog.packs.flatMap(pack => [
    `samples/instruments/${pack.id}-license.txt`, `samples/instruments/${pack.id}-readme.txt`,
    ...pack.samples.map(sample => `samples/instruments/${pack.id}/${sample.file}`),
  ]),
]);
const midiPianoManifest = JSON.parse(readFileSync(new URL('../public/midi/piano/manifest.json', import.meta.url), 'utf8'));
export const PRODUCTION_MIDI_FILES = Object.freeze([
  'midi/piano/manifest.json',
  'midi/piano/LICENSE.txt',
  ...midiPianoManifest.samples.map(sample => `midi/piano/${sample.file}`),
]);
export const PRODUCTION_BUILTIN_SKIN_FILES = Object.freeze([
  'hitcircle@2x.png',
  'hitcircleoverlay@2x.png',
  'approachcircle@2x.png',
  'reversearrow@2x.png',
  'sliderb-nd@2x.png',
  'sliderb-spec@2x.png',
  ...Array.from({ length: 10 }, (_, frame) => `sliderb${frame}@2x.png`),
  'sliderfollowcircle@2x.png',
  'sliderscorepoint@2x.png',
  ...Array.from({ length: 10 }, (_, digit) => `default-${digit}@2x.png`),
].map(file => `skins/osu-stable/${file}`));
const hitFiles = ['hitnormal', 'hitwhistle', 'hitfinish', 'hitclap'];
const bankFiles = [...hitFiles, 'sliderslide', 'slidertick', 'sliderwhistle'];
export const PRODUCTION_PUBLIC_FILES = Object.freeze([
  'favicon.svg', 'official-library-badge.svg', 'site-library-badge.svg', 'manifest.webmanifest', 'sw.js', 'THIRD-PARTY-NOTICES.txt', 'icons/pwa-192.png', 'icons/pwa-512.png',
  ...PRODUCTION_DRUM_FILES, ...PRODUCTION_INSTRUMENT_FILES, ...PRODUCTION_MIDI_FILES, ...PRODUCTION_BUILTIN_SKIN_FILES,
  'fonts/combo/ComboNumerals-Bold.bin', 'fonts/combo/ComboNumerals-Bold_0.png',
  'fonts/lazer/FontAwesome-Solid_7.png', 'fonts/lazer/FontAwesome-LICENSE.txt',
  'fonts/lazer/osu-framework-LICENCE.txt', 'fonts/lazer/SOURCES.txt',
  ...['normal', 'soft', 'drum'].flatMap(bank => bankFiles.map(file => `samples/official/v2/${bank}/${file}.wav`)),
  ...['normal', 'soft'].flatMap(bank => hitFiles.map(file => `samples/official/v2/taiko/taiko-${bank}-${file}.wav`)),
  ...['spinnerspin', 'spinnerbonus'].map(file => `samples/official/v2/spinner/${file}.wav`),
  ...['menuback', 'menuclick', 'menuhit'].map(file => `samples/official/v2/ui/${file}.wav`),
  ...['count', 'count1s', 'count2s', 'count3s', 'readys', 'gos'].map(file => `samples/official/v2/countdown/${file}.wav`),
  ...['applause', 'combobreak', 'failsound', 'sectionfail', 'sectionpass'].map(file => `samples/official/v2/other/${file}.mp3`),
]);
const approvedPublic = new Set(PRODUCTION_PUBLIC_FILES);
const DEFAULT_PUBLIC_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../public');
const DEV_ONLY_PUBLIC_DIRS = Object.freeze(['tmp-phase9']);
const DEV_ONLY_PUBLIC_ROOT_FILE_RE = /^[^/]+-probe\.html$/;

function isDevOnlyPublicFile(rel) {
  const normalized = rel.replace(/\\/g, '/');
  return DEV_ONLY_PUBLIC_DIRS.includes(normalized.split('/')[0]) || DEV_ONLY_PUBLIC_ROOT_FILE_RE.test(normalized);
}

export const FRONTEND_DEV_MARKERS = Object.freeze([
  '/tmp-phase9/', 'dev.fixture-list', 'dev.demo-track', 'dev.local-audio',
  'local-audio-input', 'fixture 导入失败', '演示节拍器 120 BPM', '__osuAudioDebug', '__osuClockDebug',
  'recentScheduled',
]);
export const WORKER_DEV_MARKERS = Object.freeze(['/api/auth/mock', 'OSU_MOCK_AUTH', 'apiAuthMock']);

export function copyProductionPublicAssets(publicDir, outDir) {
  // Validate first so a missing formal file cannot produce a partial release.
  for (const rel of PRODUCTION_PUBLIC_FILES) {
    const source = path.join(publicDir, rel);
    if (!existsSync(source) || !lstatSync(source).isFile()) {
      throw new Error(`Missing production public asset: ${rel}`);
    }
  }
  for (const rel of PRODUCTION_PUBLIC_FILES) {
    const target = path.join(outDir, rel);
    mkdirSync(path.dirname(target), { recursive: true });
    copyFileSync(path.join(publicDir, rel), target);
  }
  return [...PRODUCTION_PUBLIC_FILES];
}

function filesIn(dir, prefix = '') {
  const files = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const rel = prefix + entry.name;
    if (entry.isDirectory()) files.push(...filesIn(path.join(dir, entry.name), `${rel}/`));
    else if (entry.isFile()) files.push(rel);
    else throw new Error(`Unexpected production asset type: ${rel}`);
  }
  return files;
}

/** 反向检查：public/ 中除登记资源与已知开发文件外，不允许静默多出文件。 */
export function findUnregisteredPublicFiles(publicDir) {
  return filesIn(publicDir).filter(rel => !approvedPublic.has(rel) && !isDevOnlyPublicFile(rel));
}

export function assertNoUnregisteredPublicAssets(publicDir) {
  const unexpected = findUnregisteredPublicFiles(publicDir);
  if (unexpected.length) {
    throw new Error(`Unregistered public assets: ${unexpected.join(', ')}`);
  }
}

function assertNoDevCode(code, markers, label) {
  const found = markers.filter(marker => code.includes(marker));
  if (found.length) throw new Error(`Development code in ${label}: ${found.join(', ')}`);
}

function assertReferencedAssets(outDir, files) {
  const generated = new Set(files.filter(rel => rel.startsWith('assets/')));
  const referenced = new Set();
  const pending = ['index.html'];
  while (pending.length) {
    const current = pending.pop();
    const code = readFileSync(path.join(outDir, current), 'utf8');
    // Vite imports use ./chunk.js; its preload table uses assets/chunk.css
    // relative to the site root. Follow both from the actual generated HTML.
    const refs = /["']((?:\/|\.\.?\/|assets\/)[A-Za-z0-9_./-]+\.(?:js|css|wasm|webp))(?:[?#][^"']*)?["']/g;
    for (const match of code.matchAll(refs)) {
      const rel = path.posix.normalize(match[1].startsWith('/') ? match[1].slice(1) :
        match[1].startsWith('assets/') ? match[1] : path.posix.join(path.posix.dirname(current), match[1]));
      if (!generated.has(rel) || referenced.has(rel)) continue;
      referenced.add(rel);
      if (!rel.endsWith('.wasm') && !rel.endsWith('.webp')) pending.push(rel);
    }
  }
  for (const rel of generated) {
    if (!referenced.has(rel)) throw new Error(`Unreferenced production asset: ${rel}`);
  }
}

/** Called after Vite build and again before every production Worker build. */
export function assertProductionFrontend(outDir, publicDir = DEFAULT_PUBLIC_DIR) {
  assertNoUnregisteredPublicAssets(publicDir);
  if (!existsSync(outDir)) throw new Error('Missing production frontend build');
  const files = filesIn(outDir);
  for (const required of ['index.html', '_headers', ...PRODUCTION_PUBLIC_FILES]) {
    if (!files.includes(required)) throw new Error(`Missing production asset: ${required}`);
  }
  if (!files.some(rel => /^assets\/.+\.js$/.test(rel))) throw new Error('Missing production JavaScript bundle');
  for (const rel of files) {
    const generated = /^assets\/[A-Za-z0-9_.-]+\.(?:js|css|wasm|webp)$/.test(rel);
    if (!approvedPublic.has(rel) && rel !== 'index.html' && rel !== '_headers' && !generated) {
      throw new Error(`Unexpected production asset: ${rel}`);
    }
    if (rel.endsWith('.js')) assertNoDevCode(readFileSync(path.join(outDir, rel), 'utf8'), FRONTEND_DEV_MARKERS, rel);
  }
  assertReferencedAssets(outDir, files);
  return { files: files.length, publicFiles: PRODUCTION_PUBLIC_FILES.length };
}

export function assertProductionWorker(workerPath) {
  assertNoDevCode(readFileSync(workerPath, 'utf8'), WORKER_DEV_MARKERS, 'production Worker');
}

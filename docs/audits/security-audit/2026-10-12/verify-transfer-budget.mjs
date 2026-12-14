// Bounded, offline regression probe: at most 64 small in-memory references.
// No HTTP, credentials, database, browser, cloud upload, or persisted map payload.
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from '../../cloud/node_modules/esbuild/lib/main.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../..');
const compiled = await build({
  stdin: {
    contents: `export { downloadReceivedMap } from './src/editor/cloud/transferBundle';
      export { sha256Hex } from './src/editor/cloud/cloudBundle';
      export { createEmptyBeatmapData } from './src/editor/beatmap/types';`,
    resolveDir: root,
    sourcefile: 'bounded-transfer-budget-probe.ts',
    loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', write: false,
});
const { downloadReceivedMap, sha256Hex, createEmptyBeatmapData } = await import(
  `data:text/javascript;base64,${Buffer.from(compiled.outputFiles[0].text).toString('base64')}`
);

const references = 64;
const rawText = 'x'.repeat(64 * 1024);
const difficulty = new Blob([JSON.stringify({ kind: 'raw', text: rawText })]);
const difficultySha = await sha256Hex(difficulty);
const project = {
  id: 'bounded-budget-probe', version: 1, name: 'Bounded budget probe',
  beatmap: createEmptyBeatmapData(), formatVersion: 14, sampleMap: {},
  audioRef: null, embeddedSamples: [], difficultySet: null,
  createdAt: 1, updatedAt: 2,
};
const manifest = new Blob([JSON.stringify({
  v: 1, project, audio: null, background: null,
  backgroundFiles: [], embeddedSamples: [], extraFiles: [],
  difficulties: Array.from({ length: references }, (_, i) => ({ id: `bounded-${i}`, sha: difficultySha })),
})]);
const manifestSha = await sha256Hex(manifest);
const blobs = new Map([[manifestSha, manifest], [difficultySha, difficulty]]);
let getBlobCalls = 0;
const downloadedBytes = manifest.size + difficulty.size;
const api = {
  accept: async () => ({ save: {
    id: 'bounded', fileKey: project.id, name: project.name, createdAt: 1,
    manifest: manifestSha, blobs: [...blobs.keys()], size: downloadedBytes,
  } }),
  getBlob: async (_id, sha) => { getBlobCalls++; return blobs.get(sha); },
};
const restored = await downloadReceivedMap(api, 'bounded');
assert.equal(restored.difficulties.length, references);
assert.equal(getBlobCalls, 2);
assert.notEqual(restored.difficulties[0].stored, restored.difficulties[1].stored);
const restoredRawBytes = restored.difficulties.reduce((sum, item) => sum + Buffer.byteLength(item.stored.text), 0);
assert.equal(restoredRawBytes, references * 64 * 1024);
const result = {
  validation: 'offline bounded client-function probe',
  accepted: true, uniqueBlobs: blobs.size, references, getBlobCalls,
  downloadedBytes, restoredRawBytes,
  logicalByteAmplification: Number((restoredRawBytes / downloadedBytes).toFixed(2)),
  distinctParsedObjects: true,
  limits: 'Logical restored text bytes, not measured process RSS. No crash, IndexedDB write, server API, or production exploit was attempted.',
};
await writeFile(path.join(here, 'transfer-budget-result.json'), JSON.stringify(result, null, 2) + '\n');
console.log(JSON.stringify(result, null, 2));

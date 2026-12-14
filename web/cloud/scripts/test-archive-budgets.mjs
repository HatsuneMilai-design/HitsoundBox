/** Local workerd controls for the real archive decoders; only small fixtures/budgets. */
import './smoke-environment.mjs';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import * as esbuild from 'esbuild';
import { mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { sharedBuildOpts, copyWasmTo } from './build.mjs';
import { zipSync } from 'fflate';

const cloudDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outDir = path.join(cloudDir, '.smoke/archive-budgets');
mkdirSync(outDir, { recursive: true });
await esbuild.build({
  stdin: {
    resolveDir: cloudDir,
    contents: `
      import { openArchive } from './src/archiveReader';
      const bytes = hex => new Uint8Array(hex.match(/../g).map(v => parseInt(v,16)));
      export default { async fetch(req) {
        const p = await req.json();
        const data = bytes(p.hex);
        const bucket = {
          async head() { return { size: data.length }; },
          async get(key, opts) {
            const r = opts?.range;
            const b = r ? data.subarray(r.offset,r.offset+r.length) : data;
            return { body: new Response(b).body, arrayBuffer: async () => b.slice().buffer };
          }
        };
        let arc;
        try {
          arc = await openArchive(bucket,'pack',p.filename,p.limits || {});
          if (p.approved && arc.prepareApproved) await arc.prepareApproved(arc.entries.filter(e => p.approved.includes(e.name)));
          const e = arc.entries.find(e => e.name === p.name);
          const out = e ? await arc.extract(e) : null;
          return Response.json({ format:arc.format, length:out?.length, hex:out && Array.from(out).map(v=>v.toString(16).padStart(2,'0')).join('') });
        } catch(e) { return Response.json({ status:e.status || 500, message:e.message }); }
        finally { if(arc) await arc.dispose(); }
      } };
    `,
  },
  outfile: path.join(outDir, 'worker.mjs'),
  ...sharedBuildOpts,
});
copyWasmTo(outDir);
const mf = new Miniflare(convertV4MiniflareOptions({
  modules: [
    { type: 'ESModule', path: path.join(outDir, 'worker.mjs') },
    ...['unrar', '7zz', 'xz'].map(name => ({ type: 'CompiledWasm', path: path.join(outDir, `wasm/${name}.wasm`) })),
  ],
  compatibilityDate: '2026-09-20',
}));
let checks = 0;
const assert = (pass, message) => { checks++; if (!pass) throw new Error(message); };
const askBytes = async (filename, bytes, name, limits, approved) => {
  const hex = Buffer.from(bytes).toString('hex');
  const r = await mf.dispatchFetch('http://test/', { method:'POST', body:JSON.stringify({ hex, filename, name, limits, approved }) });
  return r.json();
};
const ask = (filename, name, limits) => askBytes(filename, readFileSync(path.join(cloudDir, '.fixtures', filename)), name, limits);
try {
  let reference;
  for (const filename of ['pack.tar', 'pack.tar.gz', 'pack.tar.bz2', 'pack.tar.xz', 'pack.7z']) {
    const r = await ask(filename, 'kick.wav');
    assert(!r.status && r.length > 0, `${filename} legitimate decode failed: ${JSON.stringify(r)}`);
    reference ??= r.hex;
    assert(r.hex === reference, `${filename} bytes changed`);
    const refused = await ask(filename, 'kick.wav', { maxContainerBytes: 16, maxFileBytes: 16 });
    assert(refused.status === 422, `${filename} small output budget was not rejected`);
    const inputRefused = await ask(filename, 'kick.wav', { maxInputBytes: 16 });
    assert(inputRefused.status === 422, `${filename} small input budget was not rejected`);
  }
  const rar = await ask('FolderTest.rar','Folder1/Folder Space/long.txt');
  assert(!rar.status && rar.length > 1000000, `RAR legitimate decode failed: ${JSON.stringify(rar)}`);
  const rarRefused = await ask('FolderTest.rar','Folder1/Folder Space/long.txt',{ maxFileBytes:16 });
  assert(rarRefused.status === 422, 'RAR metadata small file budget was not rejected');
  const zip = zipSync({ 'kick.wav': Buffer.from(reference,'hex') });
  const zipControl = await askBytes('pack.zip',zip,'kick.wav');
  assert(zipControl.hex === reference, `ZIP native raw deflate control failed: ${JSON.stringify(zipControl)}`);
  const zipForged = zip.slice();
  const cd = Buffer.from(zipForged).indexOf(Buffer.from([0x50,0x4b,0x01,0x02]));
  new DataView(zipForged.buffer).setUint32(cd+24,1,true);
  const zipRefused = await askBytes('pack.zip',zipForged,'kick.wav');
  assert(zipRefused.status === 422, `ZIP forged-size output not refused: ${JSON.stringify(zipRefused)}`);
  const zipStored = zipSync({ 'kick.wav':Buffer.from(reference,'hex') },{level:0});
  const storeControl = await askBytes('pack.zip',zipStored,'kick.wav');
  assert(storeControl.hex === reference, 'ZIP stored member bytes changed');
  const skippedZip = zipSync({ 'kick.wav':Buffer.from(reference,'hex'), 'readme.txt':new Uint8Array([65]) });
  let directoryOffset = Buffer.from(skippedZip).indexOf(Buffer.from([0x50,0x4b,0x01,0x02]));
  const firstView = new DataView(skippedZip.buffer);
  directoryOffset += 46 + firstView.getUint16(directoryOffset+28,true) + firstView.getUint16(directoryOffset+30,true) + firstView.getUint16(directoryOffset+32,true);
  firstView.setUint32(directoryOffset+24,101*1024*1024,true);
  const skipControl = await askBytes('pack.zip',skippedZip,'kick.wav');
  assert(skipControl.hex === reference, 'ZIP skipped unsupported metadata caused a new rejection');
  const sevenBytes = readFileSync(path.join(cloudDir,'.fixtures/pack.7z'));
  const approvedControl = await askBytes('pack.7z',sevenBytes,'kick.wav',undefined,['kick.wav']);
  assert(approvedControl.hex === reference, '7z approved-only extraction changed bytes');
  const unapprovedControl = await askBytes('pack.7z',sevenBytes,'readme.txt',undefined,['kick.wav']);
  assert(unapprovedControl.status === 422, '7z unapproved entry remained extractable');
  console.log(`archive budgets workerd: ${checks}/${checks} passed`);
} finally { await mf.dispose(); }

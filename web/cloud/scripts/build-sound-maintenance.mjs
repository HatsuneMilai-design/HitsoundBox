import {build} from 'esbuild';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
const cloud=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
await build({entryPoints:[path.join(cloud,'tools/sound-maintenance-worker.ts')],outfile:path.join(cloud,'maintenance-dist/worker.mjs'),
  bundle:true,format:'esm',platform:'browser',target:'es2022',define:{__OSL_DEV_AUTH__:'false'},logLevel:'warning'});
console.log('Built authenticated temporary sound maintenance worker');

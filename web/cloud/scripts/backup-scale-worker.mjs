import './smoke-environment.mjs';
import { mkdirSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { sharedBuildOpts, copyWasmTo } from './build.mjs';

const cloud = fileURLToPath(new URL('../', import.meta.url));

async function applyMigrations(db) {
  const directory = path.join(cloud, 'migrations');
  const files = readdirSync(directory).filter(name => /^\d+.*\.sql$/.test(name)).sort();
  for (const file of files) {
    let sql = '';
    let inTrigger = false;
    for (const line of readFileSync(path.join(directory, file), 'utf8').split('\n')) {
      if (!line.trim() || line.trim().startsWith('--')) continue;
      sql += line + '\n';
      if (/^\s*CREATE\s+TRIGGER\b/i.test(sql)) inTrigger = true;
      if (!/;\s*$/.test(line) || (inTrigger && !/^\s*END;\s*$/i.test(line))) continue;
      await db.prepare(sql.trim()).run();
      sql = '';
      inTrigger = false;
    }
    if (sql.trim()) await db.prepare(sql.trim()).run();
  }
}

export async function withBackupWorker(name, run, { libraryZipParts = false } = {}) {
  const out = path.join(cloud, '.smoke', name);
  const worker = path.join(out, 'worker.mjs');
  mkdirSync(out, { recursive: true });
  await build({ ...sharedBuildOpts, entryPoints: [path.join(cloud, 'src/worker.ts')], outfile: worker, logLevel: 'silent' });
  copyWasmTo(out);
  const mf = new Miniflare(convertV4MiniflareOptions({
    modules: [
      { type: 'ESModule', path: worker },
      ...['unrar', '7zz', 'xz'].map(name => ({ type: 'CompiledWasm', path: path.join(out, 'wasm', name + '.wasm') })),
    ],
    compatibilityDate: '2026-09-20', cf: false,
    d1Databases: { DB: 'isolated-scale' },
    r2Buckets: { SOUNDS: 'isolated-scale' },
    bindings: { RATE_LIMITS: 'off', EDGE_CACHE: libraryZipParts ? 'on' : 'off' },
    ...(libraryZipParts ? { durableObjects: { LIBRARY_ZIP_PARTS: { className: 'LibraryZipPartDO', useSQLite: true } } } : {}),
    outboundService: () => new Response(null, { status: 403 }),
    serviceBindings: { ASSETS: () => new Response(null, { status: 404 }) },
  }));
  try {
    const db = await mf.getD1Database('DB');
    await applyMigrations(db);
    return await run({ mf, db, cloud });
  } finally {
    await mf.dispose();
  }
}

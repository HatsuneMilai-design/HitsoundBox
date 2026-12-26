import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const cloudDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const req = createRequire(path.resolve(cloudDir, '../package.json'));
const { ESLint } = req('eslint');

/**
 * Ratchet budget for pre-existing explicit `any` usages in web/cloud/src.
 * New files must have 0; existing files may only decrease (never increase).
 */
const LEGACY_ANY_BUDGET = {
  'src/admin.ts': 19,
  'src/adminOps.ts': 54,
  'src/archiveReader.ts': 9,
  'src/beatmapInfo.ts': 16,
  'src/boundedWasmFs.ts': 7,
  'src/db.ts': 41,
  'src/guards.ts': 12,
  'src/libraries.ts': 17,
  'src/ownerFiles.ts': 3,
  'src/rarExtractor.ts': 20,
  'src/recs.ts': 12,
  'src/restoreGuards.ts': 1,
  'src/search.ts': 8,
  'src/settings.ts': 3,
  'src/uploads.ts': 17,
  'src/worker.ts': 60,
  'src/zipDownload.ts': 6,
};

const eslint = new ESLint({
  cwd: cloudDir,
  overrideConfigFile: path.join(cloudDir, 'eslint.config.js'),
});

const results = await eslint.lintFiles(['src/**/*.ts']);
const failures = [];
let totalAny = 0;
let totalBudget = 0;

for (const budget of Object.values(LEGACY_ANY_BUDGET)) totalBudget += budget;

const seen = new Set();
for (const res of results) {
  const rel = path.relative(cloudDir, res.filePath).replace(/\\/g, '/');
  seen.add(rel);
  let anyCount = 0;
  for (const msg of res.messages) {
    if (msg.ruleId === '@typescript-eslint/no-explicit-any') {
      anyCount += 1;
      continue;
    }
    const loc = `${rel}:${msg.line}:${msg.column}`;
    failures.push(`${loc} [${msg.ruleId ?? 'eslint'}] ${msg.message}`);
  }
  totalAny += anyCount;
  const budget = LEGACY_ANY_BUDGET[rel] ?? 0;
  if (anyCount > budget) {
    failures.push(
      `${rel}: explicit-any count (${anyCount}) exceeds legacy ratchet budget (${budget})`,
    );
  } else if (anyCount < budget) {
    failures.push(
      `${rel}: explicit-any count dropped (${anyCount} < ${budget}); tighten LEGACY_ANY_BUDGET['${rel}'] to ${anyCount}`,
    );
  }
}

for (const rel of Object.keys(LEGACY_ANY_BUDGET)) {
  if (!seen.has(rel)) {
    failures.push(`${rel}: stale entry in LEGACY_ANY_BUDGET (file no longer exists)`);
  }
}

if (failures.length > 0) {
  console.error(failures.join('\n'));
  process.exit(1);
}

console.log(
  `Verified web/cloud lint (${results.length} files, 0 errors, explicit-any ${totalAny}/${totalBudget}).`,
);

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const cloudDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const req = createRequire(path.resolve(cloudDir, '../package.json'));

export const LEGACY_ANY_BUDGET = {
  'src/admin.ts': 19,
  'src/adminOps.ts': 54,
  'src/archiveReader.ts': 9,
  'src/beatmapInfo.ts': 16,
  'src/boundedWasmFs.ts': 7,
  'src/db.ts': 41,
  'src/eventReviews.ts': 1,
  'src/guards.ts': 12,
  'src/libraries.ts': 17,
  'src/ownerFiles.ts': 3,
  'src/rarExtractor.ts': 20,
  'src/recs.ts': 12,
  'src/restoreGuards.ts': 1,
  'src/search.ts': 8,
  'src/settings.ts': 3,
  'src/uploads.ts': 17,
  'src/worker.ts': 59,
  'src/zipDownload.ts': 6,
};

const INLINE_ANY_RULE_OFF_RE = /\/\*[\s\S]*?\beslint\s+[\s\S]*?@typescript-eslint\/no-explicit-any\s*:\s*(?:["']?off["']?|0)\b[\s\S]*?\*\//i;

export function countExplicitAnyFromResult(res) {
  let anyCount = 0;
  for (const msg of res.messages ?? []) {
    if (msg.ruleId === '@typescript-eslint/no-explicit-any') anyCount += 1;
  }
  for (const msg of res.suppressedMessages ?? []) {
    if (msg.ruleId === '@typescript-eslint/no-explicit-any') anyCount += 1;
  }
  return anyCount;
}

export function hasInlineAnyRuleDisable(sourceText) {
  return INLINE_ANY_RULE_OFF_RE.test(sourceText);
}

async function main() {
  const { ESLint } = req('eslint');
  const eslint = new ESLint({
    cwd: cloudDir,
    overrideConfigFile: path.join(cloudDir, 'eslint.config.js'),
  });

  const results = await eslint.lintFiles(['src/**/*.ts', 'scripts/**/*.{js,mjs,cjs}']);
  const failures = [];
  let totalAny = 0;
  let totalBudget = 0;

  for (const budget of Object.values(LEGACY_ANY_BUDGET)) totalBudget += budget;

  const seen = new Set();
  for (const res of results) {
    const rel = path.relative(cloudDir, res.filePath).replace(/\\/g, '/');
    seen.add(rel);
    if (rel.endsWith('.ts') && hasInlineAnyRuleDisable(readFileSync(res.filePath, 'utf8'))) {
      failures.push(`${rel}: inline /* eslint @typescript-eslint/no-explicit-any: "off" */ comment is forbidden`);
    }
    const anyCount = countExplicitAnyFromResult(res);
    for (const msg of res.messages) {
      if (msg.ruleId === '@typescript-eslint/no-explicit-any') continue;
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
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  await main();
}

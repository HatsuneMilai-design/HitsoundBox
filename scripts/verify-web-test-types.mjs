import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const repoRoot = fileURLToPath(new URL('../', import.meta.url));
const compiler = path.join(repoRoot, 'web', 'node_modules', 'typescript');
if (!existsSync(path.join(compiler, 'package.json'))) {
  throw new Error('TypeScript is missing in web/node_modules. Run npm ci --prefix web.');
}
const ts = createRequire(import.meta.url)(compiler);

export const WEB_TEST_TSC_BASELINE = JSON.parse(
  readFileSync(path.join(repoRoot, 'scripts/web-test-tsc-baseline.json'), 'utf8'),
);

function walkTsFiles(dir, out = []) {
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === 'dist') continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walkTsFiles(full, out);
    else if (/\.tsx?$/.test(entry.name)) out.push(path.resolve(full));
  }
  return out;
}

function toRel(root, absPath) {
  return path.relative(root, absPath).split(path.sep).join('/');
}

function loadProject(configPath) {
  const configFile = ts.readConfigFile(configPath, ts.sys.readFile);
  if (configFile.error) {
    throw new Error(ts.flattenDiagnosticMessageText(configFile.error.messageText, '\n'));
  }
  const parsed = ts.parseJsonConfigFileContent(
    configFile.config,
    ts.sys,
    path.dirname(configPath),
    { noEmit: true },
    configPath,
  );
  if (parsed.errors.length > 0) {
    const messages = parsed.errors.map((d) => `TS${d.code}: ${ts.flattenDiagnosticMessageText(d.messageText, ' ')}`);
    throw new Error(`${path.basename(configPath)}: ${messages.join(' | ')}`);
  }
  return parsed;
}

export function collectWebTestDiagnostics(root = repoRoot) {
  const webRoot = path.join(root, 'web');
  const webTestsDir = path.resolve(webRoot, 'tests');
  const webTestsPrefix = webTestsDir + path.sep;
  const browserConfig = loadProject(path.join(webRoot, 'tsconfig.test.json'));
  const cloudConfig = loadProject(path.join(webRoot, 'tsconfig.test.cloud.json'));

  const diskFiles = new Set(walkTsFiles(webTestsDir).map((f) => path.normalize(f)));
  const browserTestFiles = new Set(
    browserConfig.fileNames.map((f) => path.resolve(f)).filter((f) => f.startsWith(webTestsPrefix)),
  );
  const cloudTestFiles = new Set(
    cloudConfig.fileNames.map((f) => path.resolve(f)).filter((f) => f.startsWith(webTestsPrefix)),
  );

  const uncovered = [];
  const overlapped = [];
  for (const file of [...diskFiles].sort()) {
    const inBrowser = browserTestFiles.has(file);
    const inCloud = cloudTestFiles.has(file);
    if (!inBrowser && !inCloud) uncovered.push(toRel(root, file));
    else if (inBrowser && inCloud) overlapped.push(toRel(root, file));
  }

  const counts = new Map();
  const samples = new Map();
  const programTests = new Map();

  for (const [label, parsed] of [
    ['browser', browserConfig],
    ['cloud', cloudConfig],
  ]) {
    const program = ts.createProgram(parsed.fileNames, parsed.options);
    const seenInProgram = new Set();
    for (const sf of program.getSourceFiles()) {
      const absFile = path.resolve(sf.fileName);
      if (absFile.startsWith(webTestsPrefix)) seenInProgram.add(absFile);
    }
    programTests.set(label, seenInProgram);
    const diags = ts.getPreEmitDiagnostics(program);
    for (const diag of diags) {
      if (!diag.file) continue;
      const absFile = path.resolve(diag.file.fileName);
      if (!absFile.startsWith(webTestsPrefix)) continue;
      const rel = toRel(root, absFile);
      counts.set(rel, (counts.get(rel) ?? 0) + 1);
      const list = samples.get(rel) ?? [];
      if (list.length < 3) {
        const pos = diag.file.getLineAndCharacterOfPosition(diag.start ?? 0);
        const msg = ts.flattenDiagnosticMessageText(diag.messageText, ' ');
        list.push(`[${label}] L${pos.line + 1} TS${diag.code}: ${msg}`);
        samples.set(rel, list);
      }
    }
  }

  const browserSeen = programTests.get('browser') ?? new Set();
  const cloudSeen = programTests.get('cloud') ?? new Set();
  for (const file of [...browserSeen].sort()) {
    if (cloudSeen.has(file) && !overlapped.includes(toRel(root, file))) {
      overlapped.push(toRel(root, file));
    }
  }

  return {
    totalFiles: diskFiles.size,
    uncovered,
    overlapped,
    counts,
    samples,
  };
}

export function runVerifyWebTestTypes(root = repoRoot, options = {}) {
  const baseline = options.baseline ?? WEB_TEST_TSC_BASELINE;
  const collected = options.collected ?? collectWebTestDiagnostics(root);
  const errors = [];

  const keys = Object.keys(baseline);
  let prevKey = null;
  for (const key of keys) {
    if (prevKey !== null && prevKey > key) {
      errors.push(`scripts/web-test-tsc-baseline.json: keys are not sorted ("${prevKey}" before "${key}")`);
    }
    const val = baseline[key];
    if (!Number.isInteger(val) || val < 1) {
      errors.push(`scripts/web-test-tsc-baseline.json: "${key}" must be a positive integer (got ${val})`);
    }
    prevKey = key;
  }

  for (const rel of collected.uncovered) {
    errors.push(`${rel}: not covered by web/tsconfig.test.json or web/tsconfig.test.cloud.json`);
  }
  for (const rel of collected.overlapped) {
    errors.push(`${rel}: included in both web/tsconfig.test.json and web/tsconfig.test.cloud.json`);
  }

  let totalDiags = 0;
  for (const [rel, count] of [...collected.counts.entries()].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))) {
    totalDiags += count;
    const budget = baseline[rel] ?? 0;
    if (count > budget) {
      const detail = (collected.samples.get(rel) ?? []).join(' | ');
      errors.push(
        budget === 0
          ? `${rel}: new TS diagnostics (${count}) in clean test file (${detail})`
          : `${rel}: TS diagnostics (${count}) exceed baseline (${budget}) (${detail})`,
      );
    } else if (count < budget) {
      errors.push(
        `${rel}: TS diagnostics dropped (${count} < ${budget}); tighten scripts/web-test-tsc-baseline.json`,
      );
    }
  }

  let totalBudget = 0;
  for (const [rel, budget] of Object.entries(baseline)) {
    if (Number.isInteger(budget) && budget >= 1) totalBudget += budget;
    if (collected.counts.has(rel)) continue;
    const abs = path.join(root, rel);
    if (!existsSync(abs)) {
      errors.push(`${rel}: stale entry in scripts/web-test-tsc-baseline.json (file no longer exists)`);
    } else {
      errors.push(`${rel}: TS diagnostics dropped to 0 (baseline ${budget}); remove from scripts/web-test-tsc-baseline.json`);
    }
  }

  return {
    errors,
    totalFiles: collected.totalFiles,
    totalDiags,
    totalBudget,
    filesWithDiags: collected.counts.size,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  if (process.argv.includes('--print-baseline')) {
    const { counts } = collectWebTestDiagnostics();
    const sorted = Object.fromEntries([...counts.entries()].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0)));
    console.log(JSON.stringify(sorted, null, 2));
  } else {
    const result = runVerifyWebTestTypes();
    if (result.errors.length > 0) {
      console.error(result.errors.join('\n'));
      process.exitCode = 1;
    } else {
      console.log(
        `Verified web test types (${result.totalFiles} files covered, diagnostics ${result.totalDiags}/${result.totalBudget} across ${result.filesWithDiags} legacy files).`,
      );
    }
  }
}

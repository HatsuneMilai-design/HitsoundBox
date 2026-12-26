import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const repoRoot = fileURLToPath(new URL('../', import.meta.url));
const compiler = ['web', 'desktop']
  .map((app) => path.join(repoRoot, app, 'node_modules', 'typescript'))
  .find((dir) => existsSync(path.join(dir, 'package.json')));
if (!compiler) throw new Error('TypeScript is missing. Run npm ci --prefix web or npm ci --prefix desktop.');
const ts = createRequire(import.meta.url)(compiler);

const SKIP_DIRS = new Set(['node_modules', 'dist', 'dist-out', 'dist-dev', '.smoke', '.fixtures', 'target', 'gen']);

/** Monotonic ratchet: pre-existing web/cloud/src -> web/src imports (must only decrease). */
export const LEGACY_CLOUD_WEB_IMPORTS = {
  'src/auth.ts': 1,
  'src/db.ts': 1,
  'src/editorManifestValidation.ts': 2,
  'src/editorSaves.ts': 2,
  'src/eventPosts.ts': 2,
  'src/eventReviews.ts': 1,
  'src/libraryClassification.ts': 1,
  'src/liveApi.ts': 1,
  'src/liveBlobs.ts': 1,
  'src/liveRoom.ts': 3,
  'src/social.ts': 1,
  'src/soundContentBackfill.ts': 1,
  'src/soundContents.ts': 1,
  'src/worker.ts': 1,
  'src/workshopProjects.ts': 1,
};

/** Monotonic ratchet: exact-duplicate non-shared desktop/src <-> web/src files (path-paired). */
export const EXACT_DUPLICATE_BASELINE = 234;

/** Monotonic ratchet: inline lint / TS suppression directive counts per source root (comment tokens only). */
export const LEGACY_SUPPRESSION_BUDGET = {
  'packages/shared/src': 5,
  'desktop/src': 23,
  'web/src': 26,
  'web/cloud/src': 9,
};

function walk(dir, exts, out = []) {
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, exts, out);
    else if (exts.includes(path.extname(entry.name))) out.push(full);
  }
  return out;
}

const SUPPRESSION_RE = /eslint-disable|@ts-ignore|@ts-expect-error|@ts-nocheck/g;

function unwrapExpr(expr) {
  let cur = expr;
  while (
    cur &&
    (ts.isParenthesizedExpression(cur) ||
      ts.isAsExpression(cur) ||
      ts.isTypeAssertionExpression(cur) ||
      ts.isSatisfiesExpression(cur) ||
      ts.isNonNullExpression(cur))
  ) {
    cur = cur.expression;
  }
  return cur;
}

function analyzeFile(file, text) {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const specifiers = [];
  const commentRanges = new Map();
  const jsxTextRanges = [];
  const addComments = (list) => {
    if (!list) return;
    for (const r of list) commentRanges.set(`${r.pos}:${r.end}`, r);
  };
  const visitAst = (node) => {
    if (
      (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
      node.moduleSpecifier &&
      ts.isStringLiteralLike(node.moduleSpecifier)
    ) {
      specifiers.push(node.moduleSpecifier.text);
    } else if (
      ts.isCallExpression(node) &&
      node.expression.kind === ts.SyntaxKind.ImportKeyword &&
      node.arguments.length >= 1
    ) {
      const arg = unwrapExpr(node.arguments[0]);
      if (arg && ts.isStringLiteralLike(arg)) specifiers.push(arg.text);
    } else if (
      ts.isImportEqualsDeclaration(node) &&
      ts.isExternalModuleReference(node.moduleReference) &&
      ts.isStringLiteralLike(node.moduleReference.expression)
    ) {
      specifiers.push(node.moduleReference.expression.text);
    }
    ts.forEachChild(node, visitAst);
  };
  const visitTokens = (node) => {
    if (node.kind === ts.SyntaxKind.JsxText || node.kind === ts.SyntaxKind.JsxTextAllWhiteSpaces) {
      jsxTextRanges.push([node.pos, node.end]);
    } else {
      addComments(ts.getLeadingCommentRanges(text, node.pos));
      addComments(ts.getTrailingCommentRanges(text, node.end));
    }
    for (const child of node.getChildren(source)) visitTokens(child);
  };
  visitAst(source);
  visitTokens(source);
  let suppressionCount = 0;
  for (const r of commentRanges.values()) {
    const insideJsxText = jsxTextRanges.some(([s, e]) => r.pos >= s && r.pos < e);
    if (insideJsxText) continue;
    const matches = text.slice(r.pos, r.end).match(SUPPRESSION_RE);
    if (matches) suppressionCount += matches.length;
  }
  return { specifiers, suppressionCount };
}

export function runVerifyBoundaries(root = repoRoot) {
  const errors = [];

  // Invariant A: zero @tauri-apps / desktop-only leakage in packages/shared/src or web/src (AST/lexer)
  for (const relRoot of ['packages/shared/src', 'web/src']) {
    const absRoot = path.join(root, relRoot);
    for (const file of walk(absRoot, ['.ts', '.tsx'])) {
      const text = readFileSync(file, 'utf8');
      const rel = path.relative(root, file).replace(/\\/g, '/');
      for (const spec of analyzeFile(file, text).specifiers) {
        if (spec.startsWith('@tauri-apps/') || /(?:^|\/)desktop\/src\//.test(spec)) {
          errors.push(`${rel}: forbidden desktop-only import "${spec}"`);
        }
      }
    }
  }

  // Invariant B: web/cloud/src -> web/src resolved import monotonic ratchet (AST/lexer)
  const cloudRoot = path.join(root, 'web/cloud');
  const webSrcRoot = path.resolve(root, 'web/src');
  const webSrcPrefix = webSrcRoot + path.sep;
  const seenCloud = new Set();
  const cloudFiles = walk(path.join(cloudRoot, 'src'), ['.ts']);
  let cloudTotal = 0;
  for (const file of cloudFiles) {
    const rel = path.relative(cloudRoot, file).replace(/\\/g, '/');
    seenCloud.add(rel);
    const text = readFileSync(file, 'utf8');
    let count = 0;
    for (const spec of analyzeFile(file, text).specifiers) {
      if (!spec.startsWith('.')) continue;
      const resolved = path.resolve(path.dirname(file), spec.split('?')[0]);
      if (resolved === webSrcRoot || resolved.startsWith(webSrcPrefix)) count += 1;
    }
    cloudTotal += count;
    const budget = LEGACY_CLOUD_WEB_IMPORTS[rel] ?? 0;
    if (count > budget) {
      errors.push(
        `web/cloud/${rel}: cross-boundary web/src imports (${count}) exceed legacy budget (${budget}); import from @shared/ instead`,
      );
    } else if (count < budget) {
      errors.push(
        `web/cloud/${rel}: cross-boundary web/src imports dropped (${count} < ${budget}); tighten LEGACY_CLOUD_WEB_IMPORTS['${rel}'] to ${count}`,
      );
    }
  }
  for (const rel of Object.keys(LEGACY_CLOUD_WEB_IMPORTS)) {
    if (!seenCloud.has(rel) && existsSync(path.join(cloudRoot, 'src'))) {
      errors.push(`web/cloud/${rel}: stale entry in LEGACY_CLOUD_WEB_IMPORTS`);
    }
  }

  // Invariant C: desktop/src <-> web/src non-shared exact-duplicate monotonic ratchet (path-paired)
  const sharedRoot = path.join(root, 'packages/shared/src');
  const deskRoot = path.join(root, 'desktop/src');
  const webRoot = path.join(root, 'web/src');
  let exactDupCount = 0;
  if (existsSync(deskRoot) && existsSync(webRoot)) {
    const sharedSet = new Set(
      walk(sharedRoot, ['.ts', '.tsx', '.css']).map((f) =>
        path.relative(sharedRoot, f).replace(/\\/g, '/'),
      ),
    );
    const deskMap = new Map(
      walk(deskRoot, ['.ts', '.tsx', '.css']).map((f) => [
        path.relative(deskRoot, f).replace(/\\/g, '/'),
        f,
      ]),
    );
    for (const file of walk(webRoot, ['.ts', '.tsx', '.css'])) {
      const rel = path.relative(webRoot, file).replace(/\\/g, '/');
      if (sharedSet.has(rel) || !deskMap.has(rel)) continue;
      const wTxt = readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
      const dTxt = readFileSync(deskMap.get(rel), 'utf8').replace(/\r\n/g, '\n');
      if (wTxt === dTxt) exactDupCount += 1;
    }
    if (exactDupCount > EXACT_DUPLICATE_BASELINE) {
      errors.push(
        `desktop/src <-> web/src exact duplicates (${exactDupCount}) exceed baseline (${EXACT_DUPLICATE_BASELINE}); move shared code to packages/shared/src`,
      );
    } else if (exactDupCount < EXACT_DUPLICATE_BASELINE) {
      errors.push(
        `desktop/src <-> web/src exact duplicates dropped (${exactDupCount} < ${EXACT_DUPLICATE_BASELINE}); tighten EXACT_DUPLICATE_BASELINE to ${exactDupCount}`,
      );
    }
  }

  // Invariant D: inline lint / TS suppression monotonic ratchet (real AST comment tokens only)
  let suppressionTotal = 0;
  for (const [relRoot, budget] of Object.entries(LEGACY_SUPPRESSION_BUDGET)) {
    const absRoot = path.join(root, relRoot);
    if (!existsSync(absRoot)) continue;
    let count = 0;
    for (const file of walk(absRoot, ['.ts', '.tsx'])) {
      const text = readFileSync(file, 'utf8');
      count += analyzeFile(file, text).suppressionCount;
    }
    suppressionTotal += count;
    if (count > budget) {
      errors.push(
        `${relRoot}: lint/TS suppressions (${count}) exceed legacy budget (${budget}); fix root cause instead of adding suppressions`,
      );
    } else if (count < budget) {
      errors.push(
        `${relRoot}: lint/TS suppressions dropped (${count} < ${budget}); tighten LEGACY_SUPPRESSION_BUDGET['${relRoot}'] to ${count}`,
      );
    }
  }

  return { errors, cloudTotal, exactDupCount, suppressionTotal };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const result = runVerifyBoundaries();
  if (result.errors.length > 0) {
    console.error(result.errors.join('\n'));
    process.exitCode = 1;
  } else {
    console.log(
      `Verified boundaries (cloud-web-imports ${result.cloudTotal}/20, exact-dups ${result.exactDupCount}/${EXACT_DUPLICATE_BASELINE}, suppressions ${result.suppressionTotal}/63).`,
    );
  }
}

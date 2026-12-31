import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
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
const BROWSER_ONLY_SHARED_DIRS = ['components', 'pages', 'styles', 'platform'];

export const LEGACY_CLOUD_WEB_IMPORTS = {};

export const DUPLICATE_BASELINE_PATHS = JSON.parse(
  readFileSync(path.join(repoRoot, 'scripts/duplicate-baseline.json'), 'utf8'),
);

export const EXACT_DUPLICATE_BASELINE = DUPLICATE_BASELINE_PATHS.length;

export const LEGACY_SUPPRESSION_BUDGET = {
  'packages/shared/src': 11,
  'desktop/src': 15,
  'web/src': 17,
  'web/cloud/src': 9,
};

export const LEGACY_TEST_SUPPRESSION_BUDGET = {
  'desktop/tests': 2,
  'web/tests': 32,
  'scripts': 0,
  'desktop/scripts': 0,
  'web/scripts': 0,
  'web/cloud/scripts': 0,
};

export const LEGACY_RUST_ALLOW_BUDGET = {
  'desktop/src-tauri/src': 12,
};

function matchRustRawStringPrefix(text, index) {
  let i = index;
  if (text[i] === 'b' && text[i + 1] === 'r') i += 2;
  else if (text[i] === 'c' && text[i + 1] === 'r') i += 2;
  else if (text[i] === 'r') i += 1;
  else return null;
  let hashes = 0;
  while (text[i + hashes] === '#') hashes += 1;
  if (text[i + hashes] !== '"') return null;
  return { contentStart: i + hashes + 1, hashes };
}

function consumeRustCharLiteral(text, start) {
  if (text[start + 1] === '\\') {
    let i = start + 2;
    if (i >= text.length) return start + 1;
    if (text[i] === 'x') {
      i += 3;
    } else if (text[i] === 'u' && text[i + 1] === '{') {
      const closeBrace = text.indexOf('}', i + 2);
      if (closeBrace === -1) return start + 1;
      i = closeBrace + 1;
    } else {
      i += 1;
    }
    return text[i] === "'" ? i + 1 : start + 1;
  }
  if (start + 2 < text.length && text[start + 1] !== "'" && text[start + 1] !== '\n' && text[start + 2] === "'") {
    return start + 3;
  }
  return start + 1;
}

export function countRustAllowAttributes(text) {
  let stripped = '';
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    const next = text[i + 1];
    if (ch === '/' && next === '/') {
      const end = text.indexOf('\n', i + 2);
      i = end === -1 ? text.length : end;
      stripped += ' ';
      continue;
    }
    if (ch === '/' && next === '*') {
      let depth = 1;
      i += 2;
      while (i < text.length && depth > 0) {
        if (text[i] === '/' && text[i + 1] === '*') {
          depth += 1;
          i += 2;
        } else if (text[i] === '*' && text[i + 1] === '/') {
          depth -= 1;
          i += 2;
        } else {
          i += 1;
        }
      }
      stripped += ' ';
      continue;
    }
    const rawPrefix = matchRustRawStringPrefix(text, i);
    if (rawPrefix) {
      const prev = i > 0 ? text[i - 1] : '';
      if (!/[A-Za-z0-9_]/.test(prev)) {
        const closing = '"' + '#'.repeat(rawPrefix.hashes);
        const end = text.indexOf(closing, rawPrefix.contentStart);
        i = end === -1 ? text.length : end + closing.length;
        stripped += ' ';
        continue;
      }
    }
    if ((ch === 'b' || ch === 'c') && next === '"') {
      i += 2;
      while (i < text.length) {
        if (text[i] === '\\') i += 2;
        else if (text[i] === '"') {
          i += 1;
          break;
        } else i += 1;
      }
      stripped += ' ';
      continue;
    }
    if (ch === '"') {
      i += 1;
      while (i < text.length) {
        if (text[i] === '\\') i += 2;
        else if (text[i] === '"') {
          i += 1;
          break;
        } else i += 1;
      }
      stripped += ' ';
      continue;
    }
    if (ch === "'") {
      const nextIdx = consumeRustCharLiteral(text, i);
      if (nextIdx > i + 1) {
        i = nextIdx;
        stripped += ' ';
        continue;
      }
    }
    stripped += ch;
    i += 1;
  }
  const matches = stripped.match(/#\s*!?\s*\[\s*(?:allow\s*\(|cfg_attr\s*\([^)]*\ballow\s*\()/g);
  return matches ? matches.length : 0;
}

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

const SUPPRESSION_BODY_RE = /^\s*(?:\*\s*)*(?:eslint-disable(?:-next-line|-line)?\b|eslint\s+[^*]*:\s*(?:["']?off["']?|0)\b|@ts-ignore\b|@ts-expect-error\b|@ts-nocheck\b)/i;

function countCommentSuppressions(commentText) {
  const isBlock = commentText.startsWith('/*');
  const inner = isBlock
    ? commentText.slice(2, commentText.endsWith('*/') ? -2 : undefined)
    : commentText.slice(2);
  let count = 0;
  for (const line of inner.split(/\r?\n/)) {
    if (SUPPRESSION_BODY_RE.test(line)) count += 1;
  }
  return count;
}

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

function resolveTarget(root, fromFile, spec) {
  const clean = spec.split(/[?#]/)[0];
  if (clean.startsWith('@shared/')) {
    const rest = clean.slice('@shared/'.length).replace(/^\/+/, '');
    return path.resolve(root, 'packages/shared/src', rest);
  }
  if (!clean.startsWith('.')) return null;
  return path.resolve(path.dirname(fromFile), clean);
}

function isInsideDir(target, dir) {
  if (!target) return false;
  const resolvedDir = path.resolve(dir);
  return target === resolvedDir || target.startsWith(resolvedDir + path.sep);
}

function hasBindingInPattern(name, target) {
  if (!name) return false;
  if (ts.isIdentifier(name)) return name.text === target;
  if (ts.isObjectBindingPattern(name) || ts.isArrayBindingPattern(name)) {
    return name.elements.some((el) => ts.isBindingElement(el) && hasBindingInPattern(el.name, target));
  }
  return false;
}

function nodeShadowsRequire(node) {
  const isAmbient = (stmt) => stmt.modifiers?.some((mod) => mod.kind === ts.SyntaxKind.DeclareKeyword);
  if (ts.isSourceFile(node) || ts.isBlock(node) || ts.isModuleBlock(node)) {
    return node.statements.some((stmt) => {
      if ((ts.isFunctionDeclaration(stmt) || ts.isClassDeclaration(stmt)) && !isAmbient(stmt) && stmt.name?.text === 'require') return true;
      if (ts.isVariableStatement(stmt) && !isAmbient(stmt)) {
        return stmt.declarationList.declarations.some((decl) => hasBindingInPattern(decl.name, 'require'));
      }
      if (ts.isImportDeclaration(stmt) && stmt.importClause) {
        if (stmt.importClause.name?.text === 'require') return true;
        const named = stmt.importClause.namedBindings;
        if (named && ts.isNamespaceImport(named) && named.name.text === 'require') return true;
        if (named && ts.isNamedImports(named)) {
          return named.elements.some((el) => el.name.text === 'require');
        }
      }
      return false;
    });
  }
  if (ts.isFunctionLike(node)) {
    if (ts.isFunctionExpression(node) && node.name?.text === 'require') return true;
    return node.parameters.some((p) => hasBindingInPattern(p.name, 'require'));
  }
  if (ts.isCatchClause(node) && node.variableDeclaration) {
    return hasBindingInPattern(node.variableDeclaration.name, 'require');
  }
  return false;
}

function analyzeFile(file, text) {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const imports = [];
  const commentRanges = new Map();
  const jsxTextRanges = [];
  const addComments = (list) => {
    if (!list) return;
    for (const r of list) commentRanges.set(`${r.pos}:${r.end}`, r);
  };
  const visitAst = (node, requireShadowed) => {
    const nextShadowed = requireShadowed || nodeShadowsRequire(node);
    if (
      ts.isImportDeclaration(node) &&
      node.moduleSpecifier &&
      ts.isStringLiteralLike(node.moduleSpecifier)
    ) {
      const clause = node.importClause;
      const isTypeOnly = Boolean(
        clause?.isTypeOnly ||
          (clause &&
            !clause.name &&
            clause.namedBindings &&
            ts.isNamedImports(clause.namedBindings) &&
            clause.namedBindings.elements.length > 0 &&
            clause.namedBindings.elements.every((el) => el.isTypeOnly)),
      );
      imports.push({ spec: node.moduleSpecifier.text, isTypeOnly });
    } else if (
      ts.isExportDeclaration(node) &&
      node.moduleSpecifier &&
      ts.isStringLiteralLike(node.moduleSpecifier)
    ) {
      const isTypeOnly = Boolean(
        node.isTypeOnly ||
          (node.exportClause &&
            ts.isNamedExports(node.exportClause) &&
            node.exportClause.elements.length > 0 &&
            node.exportClause.elements.every((el) => el.isTypeOnly)),
      );
      imports.push({ spec: node.moduleSpecifier.text, isTypeOnly });
    } else if (
      ts.isCallExpression(node) &&
      node.expression.kind === ts.SyntaxKind.ImportKeyword &&
      node.arguments.length >= 1
    ) {
      const arg = unwrapExpr(node.arguments[0]);
      if (arg && ts.isStringLiteralLike(arg)) imports.push({ spec: arg.text, isTypeOnly: false, isDynamic: true });
    } else if (
      !nextShadowed &&
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === 'require' &&
      node.arguments.length >= 1
    ) {
      const arg = unwrapExpr(node.arguments[0]);
      if (arg && ts.isStringLiteralLike(arg)) imports.push({ spec: arg.text, isTypeOnly: false });
    } else if (
      ts.isImportEqualsDeclaration(node) &&
      ts.isExternalModuleReference(node.moduleReference) &&
      ts.isStringLiteralLike(node.moduleReference.expression)
    ) {
      imports.push({ spec: node.moduleReference.expression.text, isTypeOnly: Boolean(node.isTypeOnly) });
    } else if (
      ts.isImportTypeNode(node) &&
      ts.isLiteralTypeNode(node.argument) &&
      ts.isStringLiteralLike(node.argument.literal)
    ) {
      imports.push({ spec: node.argument.literal.text, isTypeOnly: true });
    }
    ts.forEachChild(node, (child) => visitAst(child, nextShadowed));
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
  visitAst(source, false);
  visitTokens(source);
  let suppressionCount = 0;
  for (const r of commentRanges.values()) {
    const insideJsxText = jsxTextRanges.some(([s, e]) => r.pos >= s && r.pos < e);
    if (insideJsxText) continue;
    suppressionCount += countCommentSuppressions(text.slice(r.pos, r.end));
  }
  return { imports, specifiers: imports.map((item) => item.spec), suppressionCount };
}

export function runVerifyBoundaries(root = repoRoot, options = {}) {
  const errors = [];
  const sharedSrcRoot = path.resolve(root, 'packages/shared/src');
  const deskSrcRoot = path.resolve(root, 'desktop/src');
  const webSrcRoot = path.resolve(root, 'web/src');
  const cloudSrcRoot = path.resolve(root, 'web/cloud/src');

  const checkDirection = (relRoot, exts, forbiddenDirs, forbiddenRe, forbidTauri, label) => {
    const absRoot = path.join(root, relRoot);
    for (const file of walk(absRoot, exts)) {
      const text = readFileSync(file, 'utf8');
      const rel = path.relative(root, file).replace(/\\/g, '/');
      for (const { spec } of analyzeFile(file, text).imports) {
        const resolved = resolveTarget(root, file, spec);
        if (forbidTauri && spec.startsWith('@tauri-apps/')) {
          errors.push(`${rel}: forbidden ${label} import "${spec}"`);
          continue;
        }
        if (forbiddenDirs.some((dir) => isInsideDir(resolved, dir)) || forbiddenRe.test(spec.replace(/\\/g, '/'))) {
          errors.push(`${rel}: forbidden ${label} import "${spec}"`);
        }
      }
    }
  };

  checkDirection(
    'packages/shared/src',
    ['.ts', '.tsx'],
    [deskSrcRoot, webSrcRoot, cloudSrcRoot],
    /(?:^|\/)(?:desktop|web|web\/cloud)\/src\//,
    true,
    'cross-boundary',
  );
  checkDirection(
    'web/src',
    ['.ts', '.tsx'],
    [deskSrcRoot, cloudSrcRoot],
    /(?:^|\/)(?:desktop|web\/cloud)\/src\//,
    true,
    'desktop/cloud-only',
  );
  checkDirection(
    'desktop/src',
    ['.ts', '.tsx'],
    [webSrcRoot, cloudSrcRoot],
    /(?:^|\/)web\/(?:cloud\/)?src\//,
    false,
    'web/cloud-only',
  );

  const cloudRoot = path.join(root, 'web/cloud');
  const seenCloud = new Set();
  const cloudFiles = walk(cloudSrcRoot, ['.ts']);
  let cloudTotal = 0;
  for (const file of cloudFiles) {
    const rel = path.relative(cloudRoot, file).replace(/\\/g, '/');
    seenCloud.add(rel);
    const text = readFileSync(file, 'utf8');
    let count = 0;
    for (const { spec, isTypeOnly } of analyzeFile(file, text).imports) {
      const resolved = resolveTarget(root, file, spec);
      const normalizedSpec = spec.replace(/\\/g, '/');
      if (
        spec.startsWith('@tauri-apps/') ||
        isInsideDir(resolved, deskSrcRoot) ||
        /(?:^|\/)desktop\/src\//.test(normalizedSpec)
      ) {
        errors.push(`web/cloud/${rel}: forbidden desktop-only import "${spec}"`);
      }
      if (isInsideDir(resolved, webSrcRoot)) count += 1;
      if (
        !isTypeOnly &&
        BROWSER_ONLY_SHARED_DIRS.some((sub) => isInsideDir(resolved, path.join(sharedSrcRoot, sub)))
      ) {
        errors.push(`web/cloud/${rel}: forbidden runtime browser-only @shared import "${spec}" (use import type or move policy out of UI/platform)`);
      }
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
    if (!seenCloud.has(rel) && existsSync(cloudSrcRoot)) {
      errors.push(`web/cloud/${rel}: stale entry in LEGACY_CLOUD_WEB_IMPORTS`);
    }
  }

  const baselinePaths = options.duplicateBaselinePaths ?? DUPLICATE_BASELINE_PATHS;
  const baselineSet = new Set();
  let prevPath = null;
  for (const entry of baselinePaths) {
    if (baselineSet.has(entry)) {
      errors.push(`scripts/duplicate-baseline.json: duplicate entry "${entry}"`);
    }
    if (prevPath !== null && prevPath > entry) {
      errors.push(`scripts/duplicate-baseline.json: entries are not sorted ("${prevPath}" before "${entry}")`);
    }
    baselineSet.add(entry);
    prevPath = entry;
  }

  let exactDupCount = 0;
  if (existsSync(deskSrcRoot) && existsSync(webSrcRoot)) {
    const sharedSet = new Set(
      walk(sharedSrcRoot, ['.ts', '.tsx', '.css']).map((f) =>
        path.relative(sharedSrcRoot, f).replace(/\\/g, '/'),
      ),
    );
    const deskMap = new Map(
      walk(deskSrcRoot, ['.ts', '.tsx', '.css']).map((f) => [
        path.relative(deskSrcRoot, f).replace(/\\/g, '/'),
        f,
      ]),
    );
    const webMap = new Map(
      walk(webSrcRoot, ['.ts', '.tsx', '.css']).map((f) => [
        path.relative(webSrcRoot, f).replace(/\\/g, '/'),
        f,
      ]),
    );
    const currentExactDups = new Set();
    for (const [rel, webFile] of webMap) {
      if (sharedSet.has(rel) || !deskMap.has(rel)) continue;
      const wTxt = readFileSync(webFile, 'utf8').replace(/\r\n/g, '\n');
      const dTxt = readFileSync(deskMap.get(rel), 'utf8').replace(/\r\n/g, '\n');
      if (wTxt === dTxt) currentExactDups.add(rel);
    }
    exactDupCount = currentExactDups.size;
    for (const rel of [...currentExactDups].sort()) {
      if (!baselineSet.has(rel)) {
        errors.push(`new desktop/src <-> web/src exact duplicate "${rel}"; move shared code to packages/shared/src instead of copying`);
      }
    }
    for (const rel of [...baselineSet].sort()) {
      if (currentExactDups.has(rel)) continue;
      if (sharedSet.has(rel)) {
        errors.push(`migrated to packages/shared/src: remove "${rel}" from scripts/duplicate-baseline.json`);
      } else if (!deskMap.has(rel) || !webMap.has(rel)) {
        errors.push(`removed from desktop/src or web/src: remove "${rel}" from scripts/duplicate-baseline.json`);
      } else {
        errors.push(
          `DRIFT DETECTED on "${rel}": desktop/src and web/src diverged; sync both ends or migrate to packages/shared/src (or explicitly remove from scripts/duplicate-baseline.json if intentional platform divergence)`,
        );
      }
    }
  }

  const suppressionBudget = options.suppressionBudget ?? LEGACY_SUPPRESSION_BUDGET;
  const checkSuppressions = (budgetMap, exts, label, budgetVarName) => {
    let total = 0;
    for (const [relRoot, budget] of Object.entries(budgetMap)) {
      const absRoot = path.join(root, relRoot);
      if (!existsSync(absRoot)) continue;
      let count = 0;
      for (const file of walk(absRoot, exts)) {
        const text = readFileSync(file, 'utf8');
        count += analyzeFile(file, text).suppressionCount;
      }
      total += count;
      if (count > budget) {
        errors.push(
          `${relRoot}: ${label} (${count}) exceed legacy budget (${budget}); fix root cause instead of adding suppressions`,
        );
      } else if (count < budget) {
        errors.push(
          `${relRoot}: ${label} dropped (${count} < ${budget}); tighten ${budgetVarName}['${relRoot}'] to ${count}`,
        );
      }
    }
    return total;
  };

  const suppressionTotal = checkSuppressions(
    suppressionBudget,
    ['.ts', '.tsx'],
    'lint/TS suppressions',
    'LEGACY_SUPPRESSION_BUDGET',
  );
  const testSuppressionTotal = checkSuppressions(
    options.testSuppressionBudget ?? LEGACY_TEST_SUPPRESSION_BUDGET,
    ['.ts', '.tsx', '.mts', '.js', '.mjs', '.cjs'],
    'test/script lint/TS suppressions',
    'LEGACY_TEST_SUPPRESSION_BUDGET',
  );

  let rustAllowTotal = 0;
  for (const [relRoot, budget] of Object.entries(options.rustAllowBudget ?? LEGACY_RUST_ALLOW_BUDGET)) {
    const absRoot = path.join(root, relRoot);
    if (!existsSync(absRoot)) continue;
    let count = 0;
    for (const file of walk(absRoot, ['.rs'])) {
      count += countRustAllowAttributes(readFileSync(file, 'utf8'));
    }
    rustAllowTotal += count;
    if (count > budget) {
      errors.push(
        `${relRoot}: Rust #[allow] attributes (${count}) exceed legacy budget (${budget}); fix lint instead of allowing`,
      );
    } else if (count < budget) {
      errors.push(
        `${relRoot}: Rust #[allow] attributes dropped (${count} < ${budget}); tighten LEGACY_RUST_ALLOW_BUDGET['${relRoot}'] to ${count}`,
      );
    }
  }

  let sharedCycleCount = 0;
  if (existsSync(sharedSrcRoot)) {
    const sharedFiles = walk(sharedSrcRoot, ['.ts', '.tsx']).sort();
    const resolveSharedModule = (target) => {
      if (!target || !isInsideDir(target, sharedSrcRoot)) return null;
      const candidates = [
        target,
        `${target}.ts`,
        `${target}.tsx`,
        path.join(target, 'index.ts'),
        path.join(target, 'index.tsx'),
      ];
      if (/\.(?:js|jsx|mjs|cjs)$/.test(target)) {
        const stem = target.replace(/\.(?:js|jsx|mjs|cjs)$/, '');
        candidates.push(`${stem}.ts`, `${stem}.tsx`, `${stem}.mts`, `${stem}.cts`);
      }
      return candidates.find((candidate) => statSync(candidate, { throwIfNoEntry: false })?.isFile()) ?? null;
    };
    const isNonExecutingAssetQuery = (spec) => {
      const qIdx = spec.indexOf('?');
      if (qIdx === -1) return false;
      const hIdx = spec.indexOf('#', qIdx);
      const query = spec.slice(qIdx + 1, hIdx === -1 ? undefined : hIdx);
      const params = new URLSearchParams(query);
      return params.has('raw') || params.has('url') || params.has('worker') || params.has('inline');
    };
    const graph = new Map();
    for (const file of sharedFiles) {
      const rel = path.relative(sharedSrcRoot, file).replace(/\\/g, '/');
      const edges = new Set();
      const text = readFileSync(file, 'utf8');
      for (const { spec, isTypeOnly, isDynamic } of analyzeFile(file, text).imports) {
        if (isTypeOnly || isDynamic || isNonExecutingAssetQuery(spec)) continue;
        const resolved = resolveSharedModule(resolveTarget(root, file, spec));
        if (!resolved) continue;
        edges.add(path.relative(sharedSrcRoot, resolved).replace(/\\/g, '/'));
      }
      graph.set(rel, [...edges].sort());
    }
    const visited = new Set();
    const active = new Set();
    const seenCycles = new Set();
    const canonicalCycle = (nodes) => {
      let minIdx = 0;
      for (let i = 1; i < nodes.length; i += 1) {
        if (nodes[i] < nodes[minIdx]) minIdx = i;
      }
      const rotated = [...nodes.slice(minIdx), ...nodes.slice(0, minIdx)];
      return [...rotated, rotated[0]].join(' -> ');
    };
    const dfs = (node, trail) => {
      visited.add(node);
      active.add(node);
      for (const next of graph.get(node) ?? []) {
        if (active.has(next)) {
          const startIdx = trail.indexOf(next);
          if (startIdx !== -1) seenCycles.add(canonicalCycle(trail.slice(startIdx)));
        } else if (!visited.has(next)) {
          dfs(next, [...trail, next]);
        }
      }
      active.delete(node);
    };
    for (const node of [...graph.keys()].sort()) {
      if (!visited.has(node)) dfs(node, [node]);
    }
    const sortedCycles = [...seenCycles].sort();
    sharedCycleCount = sortedCycles.length;
    for (const cycle of sortedCycles) {
      errors.push(`packages/shared/src: runtime circular dependency detected: ${cycle}`);
    }
  }

  return { errors, cloudTotal, exactDupCount, suppressionTotal, testSuppressionTotal, rustAllowTotal, sharedCycleCount };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const result = runVerifyBoundaries();
  if (result.errors.length > 0) {
    console.error(result.errors.join('\n'));
    process.exitCode = 1;
  } else {
    const cloudBudget = Object.values(LEGACY_CLOUD_WEB_IMPORTS).reduce((a, b) => a + b, 0);
    const suppressionBudget = Object.values(LEGACY_SUPPRESSION_BUDGET).reduce((a, b) => a + b, 0);
    const testSuppressionBudget = Object.values(LEGACY_TEST_SUPPRESSION_BUDGET).reduce((a, b) => a + b, 0);
    const rustAllowBudget = Object.values(LEGACY_RUST_ALLOW_BUDGET).reduce((a, b) => a + b, 0);
    console.log(
      `Verified boundaries (cloud-web-imports ${result.cloudTotal}/${cloudBudget}, exact-dups ${result.exactDupCount}/${EXACT_DUPLICATE_BASELINE}, suppressions ${result.suppressionTotal}/${suppressionBudget}, test-suppressions ${result.testSuppressionTotal}/${testSuppressionBudget}, rust-allows ${result.rustAllowTotal}/${rustAllowBudget}, shared-cycles ${result.sharedCycleCount}/0).`,
    );
  }
}

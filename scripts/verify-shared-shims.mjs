import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isBarePackageImport } from './vite-shared-deps-plugin.mts';

const repoRoot = fileURLToPath(new URL('../', import.meta.url));
// The two workflows install their client independently. Use a client-local compiler in either layout.
const compiler = ['web', 'desktop'].map(app => path.join(repoRoot, app, 'node_modules', 'typescript'))
  .find(dir => existsSync(path.join(dir, 'package.json')));
if (!compiler) throw new Error('TypeScript is missing. Run npm ci --prefix web or npm ci --prefix desktop.');
const ts = createRequire(import.meta.url)(compiler);
const workerEntries = new Set([
  'lib/audio/peakLimiterProcessor.ts',
  'editor/audio/peakLimiterProcessor.ts',
  'editor/audio/waveform.worker.ts',
  'editor/timing/timingAnalyzer.worker.ts',
]);

function parse(file, text) {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  if (source.parseDiagnostics.length) throw new Error(`Invalid TypeScript in ${file}`);
  return source;
}

function hasDefaultExport(statement) {
  if (ts.isExportAssignment(statement)) return !statement.isExportEquals;
  if (statement.modifiers?.some(mod => mod.kind === ts.SyntaxKind.DefaultKeyword)) return true;
  return ts.isExportDeclaration(statement) && statement.exportClause &&
    ts.isNamedExports(statement.exportClause) &&
    statement.exportClause.elements.some(element => element.name.text === 'default');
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

function hasBindingInPattern(name, target) {
  if (!name) return false;
  if (ts.isIdentifier(name)) return name.text === target;
  if (ts.isObjectBindingPattern(name) || ts.isArrayBindingPattern(name)) {
    return name.elements.some(el => ts.isBindingElement(el) && hasBindingInPattern(el.name, target));
  }
  return false;
}

function nodeShadowsRequire(node) {
  const isAmbient = stmt => stmt.modifiers?.some(mod => mod.kind === ts.SyntaxKind.DeclareKeyword);
  if (ts.isSourceFile(node) || ts.isBlock(node) || ts.isModuleBlock(node)) {
    return node.statements.some(stmt => {
      if ((ts.isFunctionDeclaration(stmt) || ts.isClassDeclaration(stmt)) && !isAmbient(stmt) && stmt.name?.text === 'require') return true;
      if (ts.isVariableStatement(stmt) && !isAmbient(stmt)) {
        return stmt.declarationList.declarations.some(decl => hasBindingInPattern(decl.name, 'require'));
      }
      if (ts.isImportDeclaration(stmt) && stmt.importClause) {
        if (stmt.importClause.name?.text === 'require') return true;
        const named = stmt.importClause.namedBindings;
        if (named && ts.isNamespaceImport(named) && named.name.text === 'require') return true;
        if (named && ts.isNamedImports(named)) return named.elements.some(el => el.name.text === 'require');
      }
      return false;
    });
  }
  if (ts.isFunctionLike(node)) {
    if (ts.isFunctionExpression(node) && node.name?.text === 'require') return true;
    return node.parameters.some(p => hasBindingInPattern(p.name, 'require'));
  }
  if (ts.isCatchClause(node) && node.variableDeclaration) {
    return hasBindingInPattern(node.variableDeclaration.name, 'require');
  }
  return false;
}

function collectModuleSpecifiers(source) {
  const specifiers = [];
  const visit = (node, requireShadowed) => {
    const nextShadowed = requireShadowed || nodeShadowsRequire(node);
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
      !nextShadowed &&
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === 'require' &&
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
    } else if (
      ts.isImportTypeNode(node) &&
      ts.isLiteralTypeNode(node.argument) &&
      ts.isStringLiteralLike(node.argument.literal)
    ) {
      specifiers.push(node.argument.literal.text);
    }
    ts.forEachChild(node, child => visit(child, nextShadowed));
  };
  visit(source, false);
  return specifiers;
}

function checkImports(source, file, sharedRoot) {
  for (const fileName of collectModuleSpecifiers(source)) {
    if (isBarePackageImport(fileName)) continue;
    const target = path.resolve(path.dirname(file), fileName.split('?')[0]);
    if (!/^\.\.?\//.test(fileName) || !target.startsWith(sharedRoot + path.sep)) {
      throw new Error(`${file} imports outside shared source: ${fileName}`);
    }
    const candidates = [target, ...['.ts', '.tsx', '/index.ts', '/index.tsx'].map(suffix => target + suffix)];
    if (!candidates.some(candidate => statSync(candidate, { throwIfNoEntry: false })?.isFile())) {
      throw new Error(`${file} has unresolved import: ${fileName}`);
    }
  }
}

function checkCssImports(cssText, file, sharedRoot) {
  const stripped = cssText.replace(/\/\*[\s\S]*?\*\//g, '');
  const importRe = /@import\s+(?:url\(\s*)?(?:(['"])([^'"]+)\1|([^)\s;]+))\s*\)?/g;
  for (const match of stripped.matchAll(importRe)) {
    const specifier = (match[2] ?? match[3] ?? '').trim();
    if (!specifier || /^(?:https?:|data:)/i.test(specifier)) continue;
    const clean = specifier.split(/[?#]/)[0];
    const target = path.resolve(path.dirname(file), clean);
    if (!/^\.\.?\//.test(specifier) || !target.startsWith(sharedRoot + path.sep)) {
      throw new Error(`${file} imports outside shared source: ${specifier}`);
    }
    if (!statSync(target, { throwIfNoEntry: false })?.isFile()) {
      throw new Error(`${file} has unresolved CSS import: ${specifier}`);
    }
  }
}

const printer = ts.createPrinter({ removeComments: true, newLine: ts.NewLineKind.LineFeed });
function expectedShim(rel, target, source) {
  if (workerEntries.has(rel)) {
    const entry = `import '${target}';`;
    // The waveform worker's messages are also public types used by waveform.ts.
    return rel === 'editor/audio/waveform.worker.ts' ? `${entry}\nexport type * from '${target}';` : entry;
  }
  const entry = `export * from '${target}';`;
  return source.statements.some(hasDefaultExport) ? `${entry}\nexport { default } from '${target}';` : entry;
}

/** Check both app entry points and return the number of verified shared modules. */
export function verifySharedShims(root = repoRoot) {
  const sharedRoot = path.resolve(root, 'packages/shared/src');
  let count = 0;
  for (const entry of readdirSync(sharedRoot, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile() || !/\.(?:tsx?|css)$/.test(entry.name)) continue;
    const file = path.join(entry.parentPath, entry.name);
    const rel = path.relative(sharedRoot, file).split(path.sep).join('/');
    const isCss = path.extname(file) === '.css';
    const rawText = readFileSync(file, 'utf8');
    const source = isCss ? null : parse(file, rawText);
    if (source) checkImports(source, file, sharedRoot);
    else checkCssImports(rawText, file, sharedRoot);
    if (rel === 'platform/adapter.ts') continue;
    for (const app of ['desktop', 'web']) {
      const shim = path.resolve(root, app, 'src', rel);
      const targetFile = isCss ? file : file.slice(0, -path.extname(file).length);
      const target = path.relative(path.dirname(shim), targetFile).split(path.sep).join('/');
      const expected = isCss ? `@import '${target}';` : expectedShim(rel, target, source);
      if (!existsSync(shim)) throw new Error(`Missing shim: ${app}/src/${rel}`);
      const contents = readFileSync(shim, 'utf8');
      const actual = (isCss ? contents : printer.printFile(parse(shim, contents))).trim().replaceAll('"', "'");
      if (actual !== expected && !(workerEntries.has(rel) && actual === expected + '\nexport {};')) {
        throw new Error(`${app}/src/${rel} must forward to ${target}:\n${expected}`);
      }
    }
    count++;
  }
  if (!count) throw new Error('No shared modules found');
  return count;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  console.log(`Verified ${verifySharedShims()} shared modules in desktop and web.`);
}

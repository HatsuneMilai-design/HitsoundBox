import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const compiler = ['web', 'desktop'].map(app => join(root, app, 'node_modules/typescript')).find(existsSync);
if (!compiler) throw new Error('Install web or desktop dependencies before checking UI sources.');
const ts = createRequire(import.meta.url)(compiler);
const read = file => readFileSync(join(root, file), 'utf8');
const shared = 'packages/shared/src/components/ui';
const rangeAllowed = new Set([
  shared + '/hsb-slider-view.tsx',
  shared + '/slider.tsx',
]);
const checkboxAllowed = new Set([
  shared + '/hsb-checkbox.tsx',
  shared + '/checkbox.tsx',
]);
const switchAllowed = new Set([
  shared + '/hsb-switch.tsx',
  shared + '/switch.tsx',
]);
const nativeDialogs = new Set(['alert', 'prompt', 'confirm']);
const globalReceivers = new Set(['window', 'globalThis', 'self']);

function collectScopeBindings(node, bindings, constBindings, reactCreateElementAliases, frameChain) {
  const addPattern = name => {
    if (!name) return;
    if (ts.isIdentifier(name)) bindings.add(name.text);
    else if (ts.isObjectBindingPattern(name) || ts.isArrayBindingPattern(name)) {
      for (const el of name.elements) {
        if (ts.isBindingElement(el)) addPattern(el.name);
      }
    }
  };
  const recordConst = (declList) => {
    if ((declList.flags & ts.NodeFlags.Const) === 0) return;
    for (const decl of declList.declarations) {
      if (!ts.isIdentifier(decl.name) || !decl.initializer) continue;
      const init = unwrapExpression(decl.initializer);
      if (
        ts.isStringLiteralLike(init) ||
        ts.isObjectLiteralExpression(init) ||
        ts.isIdentifier(init)
      ) {
        constBindings.set(decl.name.text, { expr: init, scopeChain: frameChain });
      }
    }
  };
  if (ts.isSourceFile(node) || ts.isBlock(node) || ts.isModuleBlock(node)) {
    for (const stmt of node.statements) {
      if (ts.isFunctionDeclaration(stmt) || ts.isClassDeclaration(stmt)) addPattern(stmt.name);
      else if (ts.isVariableStatement(stmt)) {
        for (const decl of stmt.declarationList.declarations) addPattern(decl.name);
        recordConst(stmt.declarationList);
      } else if (ts.isImportDeclaration(stmt) && stmt.importClause) {
        addPattern(stmt.importClause.name);
        const named = stmt.importClause.namedBindings;
        const fromReact = ts.isStringLiteralLike(stmt.moduleSpecifier) && stmt.moduleSpecifier.text === 'react';
        if (named) {
          if (ts.isNamespaceImport(named)) addPattern(named.name);
          else if (ts.isNamedImports(named)) {
            for (const spec of named.elements) {
              addPattern(spec.name);
              if (fromReact && (spec.propertyName?.text ?? spec.name.text) === 'createElement') {
                reactCreateElementAliases.add(spec.name.text);
              }
            }
          }
        }
      }
    }
  } else if (
    ts.isFunctionLike(node) &&
    node.parameters
  ) {
    if (node.name && ts.isIdentifier(node.name)) bindings.add(node.name.text);
    for (const param of node.parameters) addPattern(param.name);
  } else if (ts.isCatchClause(node) && node.variableDeclaration) {
    addPattern(node.variableDeclaration.name);
  } else if (
    (ts.isForStatement(node) || ts.isForInStatement(node) || ts.isForOfStatement(node)) &&
    node.initializer &&
    ts.isVariableDeclarationList(node.initializer)
  ) {
    for (const decl of node.initializer.declarations) addPattern(decl.name);
    recordConst(node.initializer);
  }
}

function unwrapExpression(expr) {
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

function lookupConstEntry(name, scopeChain) {
  for (let i = scopeChain.length - 1; i >= 0; i--) {
    const frame = scopeChain[i];
    if (frame.bindings.has(name)) {
      return frame.constBindings.get(name);
    }
  }
  return undefined;
}

function isBareCreateElementCallTarget(name, scopeChain) {
  for (let i = scopeChain.length - 1; i >= 0; i--) {
    const frame = scopeChain[i];
    if (frame.bindings.has(name)) {
      return frame.reactCreateElementAliases.has(name);
    }
  }
  return name === 'createElement';
}

function resolveStringLiteral(expr, scopeChain, depth = 0) {
  if (!expr || depth > 4) return null;
  const unwrapped = unwrapExpression(expr);
  if (ts.isStringLiteralLike(unwrapped)) return unwrapped.text;
  if (ts.isIdentifier(unwrapped)) {
    const entry = lookupConstEntry(unwrapped.text, scopeChain);
    return entry ? resolveStringLiteral(entry.expr, entry.scopeChain, depth + 1) : null;
  }
  return null;
}

function resolveObjectLiteral(expr, scopeChain, depth = 0) {
  if (!expr || depth > 4) return null;
  const unwrapped = unwrapExpression(expr);
  if (ts.isObjectLiteralExpression(unwrapped)) return { obj: unwrapped, scopeChain };
  if (ts.isIdentifier(unwrapped)) {
    const entry = lookupConstEntry(unwrapped.text, scopeChain);
    return entry ? resolveObjectLiteral(entry.expr, entry.scopeChain, depth + 1) : null;
  }
  return null;
}

function getPropertyNameFromAccess(node) {
  if (ts.isPropertyAccessExpression(node)) return node.name.text;
  if (ts.isElementAccessExpression(node) && ts.isStringLiteralLike(node.argumentExpression)) {
    return node.argumentExpression.text;
  }
  return '';
}

function getObjectPropEntry(prop) {
  if (ts.isShorthandPropertyAssignment(prop)) {
    return { name: prop.name.text, valueExpr: prop.name };
  }
  if (ts.isPropertyAssignment(prop)) {
    const name = ts.isIdentifier(prop.name) || ts.isStringLiteralLike(prop.name) ? prop.name.text : '';
    return { name, valueExpr: prop.initializer };
  }
  return { name: '', valueExpr: null };
}

export function scanUiSourceViolations(file, sourceText) {
  const findings = [];
  const source = ts.createSourceFile(file, sourceText, ts.ScriptTarget.Latest, true);
  const report = (node, message) => {
    const line = source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
    findings.push({ file, line, message });
  };
  const allowRange = rangeAllowed.has(file);
  const allowCheckbox = checkboxAllowed.has(file);
  const allowSwitch = switchAllowed.has(file);

  const checkControlPropsObject = (obj, isInput, reportNode, scopeChain) => {
    for (const prop of obj.properties) {
      const { name: propName, valueExpr } = getObjectPropEntry(prop);
      if (!valueExpr) continue;
      if (isInput && propName === 'type') {
        const typeVal = resolveStringLiteral(valueExpr, scopeChain);
        if (!allowRange && typeVal === 'range') report(reportNode ?? prop, 'Use HsbSlider or HsbSliderField');
        if (!allowCheckbox && typeVal === 'checkbox') report(reportNode ?? prop, 'Use HsbCheckbox');
      } else if (!allowSwitch && propName === 'role') {
        const roleVal = resolveStringLiteral(valueExpr, scopeChain);
        if (roleVal === 'switch') report(reportNode ?? prop, 'Use HsbSwitch');
      }
    }
  };

  function visit(node, scopeChain) {
    let nextChain = scopeChain;
    if (
      ts.isSourceFile(node) ||
      ts.isBlock(node) ||
      ts.isModuleBlock(node) ||
      ts.isFunctionLike(node) ||
      ts.isCatchClause(node) ||
      ts.isForStatement(node) ||
      ts.isForInStatement(node) ||
      ts.isForOfStatement(node)
    ) {
      const bindings = new Set();
      const constBindings = new Map();
      const reactCreateElementAliases = new Set();
      const frame = { bindings, constBindings, reactCreateElementAliases };
      const candidateChain = [...scopeChain, frame];
      collectScopeBindings(node, bindings, constBindings, reactCreateElementAliases, candidateChain);
      if (bindings.size > 0) nextChain = candidateChain;
    }
    const isLocallyBound = name => nextChain.some(frame => frame.bindings.has(name));

    if ((ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node))) {
      const tagName = node.tagName.getText(source);
      if (tagName === 'select') report(node, 'Use AppSelect');
      const isInput = tagName === 'input' || tagName === 'Input';
      for (const attr of node.attributes.properties) {
        if (ts.isJsxAttribute(attr) && attr.initializer) {
          const attrName = attr.name.getText(source);
          const value = ts.isJsxExpression(attr.initializer) ? attr.initializer.expression : attr.initializer;
          if (isInput && attrName === 'type') {
            const typeVal = resolveStringLiteral(value, nextChain);
            if (!allowRange && typeVal === 'range') report(attr, 'Use HsbSlider or HsbSliderField');
            if (!allowCheckbox && typeVal === 'checkbox') report(attr, 'Use HsbCheckbox');
          } else if (!allowSwitch && attrName === 'role') {
            const roleVal = resolveStringLiteral(value, nextChain);
            if (roleVal === 'switch') report(attr, 'Use HsbSwitch');
          }
        } else if (ts.isJsxSpreadAttribute(attr)) {
          const resolved = resolveObjectLiteral(attr.expression, nextChain);
          if (resolved) checkControlPropsObject(resolved.obj, isInput, attr, resolved.scopeChain);
        }
      }
    }

    if (ts.isCallExpression(node)) {
      const callee = unwrapExpression(node.expression);
      if (ts.isIdentifier(callee) && nativeDialogs.has(callee.text) && !isLocallyBound(callee.text)) {
        report(node, 'Use ' + callee.text + 'Dialog');
      } else if (ts.isPropertyAccessExpression(callee) || ts.isElementAccessExpression(callee)) {
        const receiver = unwrapExpression(callee.expression);
        if (ts.isIdentifier(receiver) && globalReceivers.has(receiver.text) && !isLocallyBound(receiver.text)) {
          const name = getPropertyNameFromAccess(callee);
          if (nativeDialogs.has(name)) report(node, 'Use ' + name + 'Dialog');
        }
      }

      const isCreateElement =
        (ts.isIdentifier(callee) && isBareCreateElementCallTarget(callee.text, nextChain)) ||
        ((ts.isPropertyAccessExpression(callee) || ts.isElementAccessExpression(callee)) &&
          getPropertyNameFromAccess(callee) === 'createElement');
      if (isCreateElement && node.arguments.length >= 1) {
        const tag = resolveStringLiteral(node.arguments[0], nextChain);
        if (tag === 'select') {
          report(node, 'Use AppSelect');
        } else if (node.arguments.length >= 2) {
          const resolved = resolveObjectLiteral(node.arguments[1], nextChain);
          if (resolved) {
            checkControlPropsObject(resolved.obj, tag === 'input', node, resolved.scopeChain);
          }
        }
      }
    }

    if (ts.isVariableDeclaration(node) && node.initializer) {
      const init = unwrapExpression(node.initializer);
      if (ts.isObjectBindingPattern(node.name) && ts.isIdentifier(init) && globalReceivers.has(init.text) && !isLocallyBound(init.text)) {
        for (const el of node.name.elements) {
          if (!ts.isBindingElement(el)) continue;
          const propName = el.propertyName
            ? (ts.isIdentifier(el.propertyName) || ts.isStringLiteralLike(el.propertyName) ? el.propertyName.text : '')
            : (ts.isIdentifier(el.name) ? el.name.text : '');
          if (nativeDialogs.has(propName)) report(el, 'Use ' + propName + 'Dialog');
        }
      } else if (ts.isIdentifier(init) && nativeDialogs.has(init.text) && !isLocallyBound(init.text)) {
        report(node, 'Use ' + init.text + 'Dialog');
      } else if (ts.isPropertyAccessExpression(init) || ts.isElementAccessExpression(init)) {
        const receiver = unwrapExpression(init.expression);
        if (ts.isIdentifier(receiver) && globalReceivers.has(receiver.text) && !isLocallyBound(receiver.text)) {
          const name = getPropertyNameFromAccess(init);
          if (nativeDialogs.has(name)) report(node, 'Use ' + name + 'Dialog');
        }
      }
    }

    if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind === ts.SyntaxKind.EqualsToken
    ) {
      const rhs = unwrapExpression(node.right);
      if (
        ts.isObjectLiteralExpression(node.left) &&
        ts.isIdentifier(rhs) &&
        globalReceivers.has(rhs.text) &&
        !isLocallyBound(rhs.text)
      ) {
        for (const prop of node.left.properties) {
          const propName =
            ts.isShorthandPropertyAssignment(prop)
              ? prop.name.text
              : ts.isPropertyAssignment(prop) && (ts.isIdentifier(prop.name) || ts.isStringLiteralLike(prop.name))
                ? prop.name.text
                : '';
          if (nativeDialogs.has(propName)) report(prop, 'Use ' + propName + 'Dialog');
        }
      } else if (ts.isIdentifier(rhs) && nativeDialogs.has(rhs.text) && !isLocallyBound(rhs.text)) {
        report(node, 'Use ' + rhs.text + 'Dialog');
      } else if (ts.isPropertyAccessExpression(rhs) || ts.isElementAccessExpression(rhs)) {
        const receiver = unwrapExpression(rhs.expression);
        if (ts.isIdentifier(receiver) && globalReceivers.has(receiver.text) && !isLocallyBound(receiver.text)) {
          const name = getPropertyNameFromAccess(rhs);
          if (nativeDialogs.has(name)) report(node, 'Use ' + name + 'Dialog');
        }
      }
    }
    ts.forEachChild(node, child => visit(child, nextChain));
  }

  visit(source, []);
  return findings;
}

function* files(dir) {
  for (const entry of readdirSync(join(root, dir), { withFileTypes: true })) {
    const file = dir + '/' + entry.name;
    if (entry.isDirectory()) {
      if (entry.name !== 'tests') yield* files(file);
    } else if (!entry.name.includes('.test.')) yield file;
  }
}

export function runVerifyUiLibrary() {
  let errors = 0;
  function fail(file, line, reason) {
    console.error(file + ':' + line + ': ' + reason);
    errors++;
  }

  for (const dir of ['packages/shared/src', 'desktop/src', 'web/src']) {
    for (const file of files(dir)) {
      if (/\.tsx?$/.test(file)) {
        for (const f of scanUiSourceViolations(file, read(file))) {
          fail(f.file, f.line, f.message);
        }
      }
    }
  }

  for (const mirror of ['web/src/components/ui', 'desktop/src/components/ui']) {
    for (const [from, to] of [[shared, mirror], [mirror, shared]]) {
      for (const file of files(from)) {
        const target = to + file.slice(from.length);
        if (!existsSync(join(root, target))) fail(file, 1, 'Missing mirror ' + target);
      }
    }
    for (const file of files(mirror)) {
      const rel = file.slice(mirror.length);
      const expectedTarget = resolve(root, shared + rel);
      const body = read(file).trim();
      if (file.endsWith('.css')) {
        const m = /^@import\s+(['"])([^'"]+)\1\s*;?$/.exec(body);
        if (!m || resolve(root, dirname(file), m[2]) !== expectedTarget) {
          fail(file, 1, 'Expected CSS shim to @import ' + shared + rel);
        }
      } else if (/\.tsx?$/.test(file)) {
        const m = /from\s+(['"])([^'"]+)\1/.exec(body);
        const targetNoExt = expectedTarget.replace(/\.tsx?$/, '');
        if (!m || resolve(root, dirname(file), m[2]).replace(/\.tsx?$/, '') !== targetNoExt) {
          fail(file, 1, 'Expected TS shim to forward ' + shared + rel);
        }
      }
    }
  }

  const motion = join(root, 'packages/shared/src/styles/motion.css');
  for (const app of ['desktop', 'web']) {
    const file = app + '/src/styles/motion.css';
    const css = existsSync(join(root, file)) ? read(file).trim() : '';
    const match = /^@import\s+(['"])([^'"]+)\1\s*;?$/.exec(css);
    if (!match || resolve(root, dirname(file), match[2]) !== motion || !existsSync(motion)) {
      fail(file, 1, 'Expected an import of packages/shared/src/styles/motion.css');
    }
    const lazerFile = app + '/src/styles/lazer.css';
    const lazerCss = existsSync(join(root, lazerFile)) ? read(lazerFile) : '';
    if (!/@import\s+['"]\.\/motion\.css['"]\s*;/.test(lazerCss)) {
      fail(lazerFile, 1, 'Expected lazer.css to import ./motion.css');
    }
  }
  return errors;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  if (runVerifyUiLibrary() > 0) process.exitCode = 1;
  else console.log('Verified UI controls, native dialogs, shared/desktop/web mirrors and motion imports.');
}

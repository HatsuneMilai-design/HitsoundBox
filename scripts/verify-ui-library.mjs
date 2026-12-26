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

function collectScopeBindings(node, bindings, constBindings, reactCreateElementAliases, reactNamespaceAliases, frameChain) {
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
        ts.isIdentifier(init) ||
        ts.isPropertyAccessExpression(init) ||
        ts.isElementAccessExpression(init)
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
        const fromReact = ts.isStringLiteralLike(stmt.moduleSpecifier) && stmt.moduleSpecifier.text === 'react';
        if (stmt.importClause.name) {
          addPattern(stmt.importClause.name);
          if (fromReact) reactNamespaceAliases.add(stmt.importClause.name.text);
        }
        const named = stmt.importClause.namedBindings;
        if (named) {
          if (ts.isNamespaceImport(named)) {
            addPattern(named.name);
            if (fromReact) reactNamespaceAliases.add(named.name.text);
          } else if (ts.isNamedImports(named)) {
            for (const spec of named.elements) {
              addPattern(spec.name);
              const importedName = spec.propertyName?.text ?? spec.name.text;
              if (fromReact && importedName === 'createElement') {
                reactCreateElementAliases.add(spec.name.text);
              }
              if (fromReact && importedName === 'default') {
                reactNamespaceAliases.add(spec.name.text);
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

function isReactNamespaceTarget(name, scopeChain, depth = 0) {
  if (depth > 4) return false;
  for (let i = scopeChain.length - 1; i >= 0; i--) {
    const frame = scopeChain[i];
    if (frame.bindings.has(name)) {
      if (frame.reactNamespaceAliases.has(name)) return true;
      const entry = frame.constBindings.get(name);
      if (entry && ts.isIdentifier(entry.expr)) {
        return isReactNamespaceTarget(entry.expr.text, entry.scopeChain, depth + 1);
      }
      return false;
    }
  }
  return name === 'React';
}

function isGlobalReceiverExpr(expr, scopeChain, depth = 0) {
  if (!expr || depth > 4) return false;
  const unwrapped = unwrapExpression(expr);
  if (ts.isPropertyAccessExpression(unwrapped) || ts.isElementAccessExpression(unwrapped)) {
    const propName = getPropertyNameFromAccess(unwrapped, scopeChain);
    return globalReceivers.has(propName) && isGlobalReceiverExpr(unwrapped.expression, scopeChain, depth + 1);
  }
  if (!ts.isIdentifier(unwrapped)) return false;
  const name = unwrapped.text;
  let bound = false;
  for (let i = scopeChain.length - 1; i >= 0; i--) {
    const frame = scopeChain[i];
    if (frame.bindings.has(name)) {
      bound = true;
      const entry = frame.constBindings.get(name);
      if (entry) return isGlobalReceiverExpr(entry.expr, entry.scopeChain, depth + 1);
      return false;
    }
  }
  return !bound && globalReceivers.has(name);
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

function getPropertyNameFromAccess(node, scopeChain) {
  if (ts.isPropertyAccessExpression(node)) return node.name.text;
  if (ts.isElementAccessExpression(node)) {
    return resolveStringLiteral(node.argumentExpression, scopeChain) ?? '';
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

  const collectEffectiveControlProps = (obj, scopeChain, acc, depth = 0) => {
    for (const prop of obj.properties) {
      if (ts.isSpreadAssignment(prop)) {
        if (depth < 4) {
          const nested = resolveObjectLiteral(prop.expression, scopeChain);
          if (nested) collectEffectiveControlProps(nested.obj, nested.scopeChain, acc, depth + 1);
        }
        continue;
      }
      const { name: propName, valueExpr } = getObjectPropEntry(prop);
      if (!valueExpr) continue;
      if (propName === 'type') {
        acc.type = { value: resolveStringLiteral(valueExpr, scopeChain)?.toLowerCase() ?? null, node: prop };
      } else if (propName === 'role') {
        acc.role = { value: resolveStringLiteral(valueExpr, scopeChain)?.toLowerCase() ?? null, node: prop };
      }
    }
  };

  const checkControlPropsObject = (obj, isInput, reportNode, scopeChain) => {
    const acc = { type: null, role: null };
    collectEffectiveControlProps(obj, scopeChain, acc, 0);
    if (isInput && acc.type) {
      if (!allowRange && acc.type.value === 'range') report(reportNode ?? acc.type.node, 'Use HsbSlider or HsbSliderField');
      if (!allowCheckbox && acc.type.value === 'checkbox') report(reportNode ?? acc.type.node, 'Use HsbCheckbox');
    }
    if (!allowSwitch && acc.role && acc.role.value === 'switch') {
      report(reportNode ?? acc.role.node, 'Use HsbSwitch');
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
      const reactNamespaceAliases = new Set();
      const frame = { bindings, constBindings, reactCreateElementAliases, reactNamespaceAliases };
      const candidateChain = [...scopeChain, frame];
      collectScopeBindings(node, bindings, constBindings, reactCreateElementAliases, reactNamespaceAliases, candidateChain);
      if (bindings.size > 0) nextChain = candidateChain;
    }
    const isLocallyBound = name => nextChain.some(frame => frame.bindings.has(name));

    if ((ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node))) {
      const tagName = node.tagName.getText(source);
      if (tagName === 'select') report(node, 'Use AppSelect');
      const isInput = tagName === 'input' || tagName === 'Input';
      const acc = { type: null, role: null };
      for (const attr of node.attributes.properties) {
        if (ts.isJsxAttribute(attr) && attr.initializer) {
          const attrName = attr.name.getText(source);
          const value = ts.isJsxExpression(attr.initializer) ? attr.initializer.expression : attr.initializer;
          if (attrName === 'type') {
            acc.type = { value: resolveStringLiteral(value, nextChain)?.toLowerCase() ?? null, node: attr };
          } else if (attrName === 'role') {
            acc.role = { value: resolveStringLiteral(value, nextChain)?.toLowerCase() ?? null, node: attr };
          }
        } else if (ts.isJsxSpreadAttribute(attr)) {
          const resolved = resolveObjectLiteral(attr.expression, nextChain);
          if (resolved) collectEffectiveControlProps(resolved.obj, resolved.scopeChain, acc, 0);
        }
      }
      if (isInput && acc.type) {
        if (!allowRange && acc.type.value === 'range') report(acc.type.node, 'Use HsbSlider or HsbSliderField');
        if (!allowCheckbox && acc.type.value === 'checkbox') report(acc.type.node, 'Use HsbCheckbox');
      }
      if (!allowSwitch && acc.role && acc.role.value === 'switch') {
        report(acc.role.node, 'Use HsbSwitch');
      }
    }

    if (ts.isCallExpression(node)) {
      const callee = unwrapExpression(node.expression);
      if (ts.isIdentifier(callee) && nativeDialogs.has(callee.text) && !isLocallyBound(callee.text)) {
        report(node, 'Use ' + callee.text + 'Dialog');
      } else if (ts.isPropertyAccessExpression(callee) || ts.isElementAccessExpression(callee)) {
        if (isGlobalReceiverExpr(callee.expression, nextChain)) {
          const name = getPropertyNameFromAccess(callee, nextChain);
          if (nativeDialogs.has(name)) report(node, 'Use ' + name + 'Dialog');
        }
      }

      const isCreateElement =
        (ts.isIdentifier(callee) && isBareCreateElementCallTarget(callee.text, nextChain)) ||
        ((ts.isPropertyAccessExpression(callee) || ts.isElementAccessExpression(callee)) &&
          getPropertyNameFromAccess(callee, nextChain) === 'createElement' &&
          ts.isIdentifier(unwrapExpression(callee.expression)) &&
          isReactNamespaceTarget(unwrapExpression(callee.expression).text, nextChain));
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
      if (ts.isObjectBindingPattern(node.name) && isGlobalReceiverExpr(init, nextChain)) {
        for (const el of node.name.elements) {
          if (!ts.isBindingElement(el)) continue;
          const propName = el.propertyName
            ? (ts.isIdentifier(el.propertyName) || ts.isStringLiteralLike(el.propertyName)
              ? el.propertyName.text
              : ts.isComputedPropertyName(el.propertyName)
                ? (resolveStringLiteral(el.propertyName.expression, nextChain) ?? '')
                : '')
            : (ts.isIdentifier(el.name) ? el.name.text : '');
          if (nativeDialogs.has(propName)) report(el, 'Use ' + propName + 'Dialog');
        }
      } else if (ts.isIdentifier(init) && nativeDialogs.has(init.text) && !isLocallyBound(init.text)) {
        report(node, 'Use ' + init.text + 'Dialog');
      } else if (ts.isPropertyAccessExpression(init) || ts.isElementAccessExpression(init)) {
        if (isGlobalReceiverExpr(init.expression, nextChain)) {
          const name = getPropertyNameFromAccess(init, nextChain);
          if (nativeDialogs.has(name)) report(node, 'Use ' + name + 'Dialog');
        }
      }
    }

    if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind === ts.SyntaxKind.EqualsToken
    ) {
      const rhs = unwrapExpression(node.right);
      if (ts.isObjectLiteralExpression(node.left) && isGlobalReceiverExpr(rhs, nextChain)) {
        for (const prop of node.left.properties) {
          const propName =
            ts.isShorthandPropertyAssignment(prop)
              ? prop.name.text
              : ts.isPropertyAssignment(prop)
                ? (ts.isIdentifier(prop.name) || ts.isStringLiteralLike(prop.name)
                  ? prop.name.text
                  : ts.isComputedPropertyName(prop.name)
                    ? (resolveStringLiteral(prop.name.expression, nextChain) ?? '')
                    : '')
                : '';
          if (nativeDialogs.has(propName)) report(prop, 'Use ' + propName + 'Dialog');
        }
      } else if (ts.isIdentifier(rhs) && nativeDialogs.has(rhs.text) && !isLocallyBound(rhs.text)) {
        report(node, 'Use ' + rhs.text + 'Dialog');
      } else if (ts.isPropertyAccessExpression(rhs) || ts.isElementAccessExpression(rhs)) {
        if (isGlobalReceiverExpr(rhs.expression, nextChain)) {
          const name = getPropertyNameFromAccess(rhs, nextChain);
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

function stripCssComments(cssText) {
  let out = '';
  let i = 0;
  while (i < cssText.length) {
    const ch = cssText[i];
    const next = cssText[i + 1];
    if (ch === '/' && next === '*') {
      const end = cssText.indexOf('*/', i + 2);
      i = end === -1 ? cssText.length : end + 2;
      out += ' ';
      continue;
    }
    if (ch === '"' || ch === "'") {
      out += ch;
      i += 1;
      while (i < cssText.length) {
        const s = cssText[i];
        if (s === '\\') {
          out += cssText.slice(i, i + 2);
          i += 2;
          continue;
        }
        out += s;
        i += 1;
        if (s === ch) break;
      }
      continue;
    }
    out += ch;
    i += 1;
  }
  return out;
}

function findCssStatementEnd(text, start) {
  for (let i = start; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === '"' || ch === "'") {
      i += 1;
      while (i < text.length) {
        if (text[i] === '\\') {
          i += 2;
          continue;
        }
        if (text[i] === ch) break;
        i += 1;
      }
      continue;
    }
    if (ch === '{') return { type: 'brace', index: i };
    if (ch === ';') return { type: 'semi', index: i };
  }
  return null;
}

export function hasActiveMotionImport(cssText) {
  const cleaned = stripCssComments(cssText);
  let i = 0;
  while (i < cleaned.length) {
    while (i < cleaned.length && /\s/.test(cleaned[i])) i += 1;
    if (i >= cleaned.length || cleaned[i] !== '@') break;
    const end = findCssStatementEnd(cleaned, i);
    if (!end || end.type === 'brace') break;
    const stmt = cleaned.slice(i, end.index + 1).trim();
    if (/^@import\s+(?:url\(\s*(?:['"]\.\/motion\.css['"]|\.\/motion\.css)\s*\)|['"]\.\/motion\.css['"])\s*;$/.test(stmt)) {
      return true;
    }
    if (!/^@(?:import|charset|layer|namespace)\b/i.test(stmt)) break;
    i = end.index + 1;
  }
  return false;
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
    if (!hasActiveMotionImport(lazerCss)) {
      fail(lazerFile, 1, 'Expected lazer.css to import ./motion.css');
    }
  }
  return errors;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  if (runVerifyUiLibrary() > 0) process.exitCode = 1;
  else console.log('Verified UI controls, native dialogs, shared/desktop/web mirrors and motion imports.');
}

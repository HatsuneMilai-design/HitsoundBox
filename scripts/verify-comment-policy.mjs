import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const compiler = ['web', 'desktop']
  .map((app) => path.join(repoRoot, app, 'node_modules', 'typescript'))
  .find((dir) => existsSync(path.join(dir, 'package.json')));
if (!compiler) {
  throw new Error('TypeScript is missing. Run npm ci --prefix web or npm ci --prefix desktop.');
}
const ts = createRequire(import.meta.url)(compiler);

const SCAN_PREFIXES = [
  'packages/shared/src/',
  'desktop/src/',
  'web/src/',
  'web/cloud/src/',
  'desktop/src-tauri/src/',
  'scripts/',
  'desktop/scripts/',
  'web/scripts/',
  'web/cloud/scripts/',
];

const EXCLUDED_EXACT = new Set(['web/cloud/src/boundedBzip2.ts']);
const EXCLUDED_SUBSTRINGS = ['/licenses/', '/dist/', '/ui-audit/', '/node_modules/', '/target/'];

const URL_RE = /https?:\/\/[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?(?::\d+)?(?:[/?#][^\s*'"]*)?/i;
const DIRECTIVE_RE = /^\s*(?:\*\s*)*(?:eslint-disable(?:-next-line|-line)?\b|eslint-enable\b|eslint\s+[^*]*:\s*(?:["']?off["']?|0)\b|@ts-ignore\b|@ts-expect-error\b|@ts-nocheck\b|@ts-check\b|@vite-ignore\b|@vitest-environment\b|v8 ignore\b|istanbul ignore\b|c8 ignore\b|prettier-ignore\b|@__PURE__\b|@license\b|SPDX-License-Identifier:|Copyright\b|\/\/\/\s*<reference\b)/i;

function lineNumberAt(text, offset) {
  let line = 1;
  for (let i = 0; i < offset; i += 1) {
    if (text.charCodeAt(i) === 10) line += 1;
  }
  return line;
}

export function extractTsComments(filePath, text) {
  const source = ts.createSourceFile(filePath, text, ts.ScriptTarget.Latest, true);
  const ranges = new Map();
  const jsxTextRanges = [];
  const add = (list) => {
    if (!list) return;
    for (const r of list) ranges.set(`${r.pos}:${r.end}`, r);
  };
  const visit = (node) => {
    if (node.kind === ts.SyntaxKind.JsxText || node.kind === ts.SyntaxKind.JsxTextAllWhiteSpaces) {
      jsxTextRanges.push([node.pos, node.end]);
    } else {
      add(ts.getLeadingCommentRanges(text, node.pos));
      add(ts.getTrailingCommentRanges(text, node.end));
    }
    for (const child of node.getChildren(source)) visit(child);
  };
  visit(source);

  const comments = [];
  for (const r of ranges.values()) {
    if (jsxTextRanges.some(([s, e]) => r.pos >= s && r.pos < e)) continue;
    const raw = text.slice(r.pos, r.end);
    const kind = raw.startsWith('/**') && !raw.startsWith('/***') ? 'jsdoc' : 'plain';
    comments.push({
      startLine: lineNumberAt(text, r.pos),
      endLine: lineNumberAt(text, Math.max(r.pos, r.end - 1)),
      text: raw,
      kind,
    });
  }
  comments.sort((a, b) => a.startLine - b.startLine || a.endLine - b.endLine);
  return comments;
}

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

function consumeRustRawString(text, contentStart, hashes) {
  const closing = '"' + '#'.repeat(hashes);
  const end = text.indexOf(closing, contentStart);
  return end === -1 ? text.length : end + closing.length;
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
    if (text[i] === "'") return i + 1;
    return start + 1;
  }
  if (start + 2 < text.length && text[start + 1] !== "'" && text[start + 1] !== '\n' && text[start + 2] === "'") {
    return start + 3;
  }
  return start + 1;
}

export function extractRustComments(text) {
  const comments = [];
  let i = 0;
  let line = 1;
  const advanceTo = (target) => {
    while (i < target) {
      if (text.charCodeAt(i) === 10) line += 1;
      i += 1;
    }
  };
  while (i < text.length) {
    const ch = text[i];
    const next = text[i + 1];
    if (ch === '/' && next === '/') {
      const start = i;
      const startLine = line;
      let end = text.indexOf('\n', i + 2);
      if (end === -1) end = text.length;
      const raw = text.slice(start, end);
      const isDoc =
        (raw.startsWith('///') && !raw.startsWith('////')) ||
        raw.startsWith('//!');
      comments.push({ startLine, endLine: startLine, text: raw, kind: isDoc ? 'doc' : 'plain' });
      advanceTo(end);
      continue;
    }
    if (ch === '/' && next === '*') {
      const start = i;
      const startLine = line;
      let depth = 1;
      i += 2;
      while (i < text.length && depth > 0) {
        if (text.charCodeAt(i) === 10) {
          line += 1;
          i += 1;
          continue;
        }
        if (text[i] === '/' && text[i + 1] === '*') {
          depth += 1;
          i += 2;
          continue;
        }
        if (text[i] === '*' && text[i + 1] === '/') {
          depth -= 1;
          i += 2;
          continue;
        }
        i += 1;
      }
      const raw = text.slice(start, i);
      const isDoc = (raw.startsWith('/**') && !raw.startsWith('/***') && raw !== '/**/') || raw.startsWith('/*!');
      const endLine = raw.endsWith('\n') ? line - 1 : line;
      comments.push({ startLine, endLine: Math.max(startLine, endLine), text: raw, kind: isDoc ? 'doc' : 'plain' });
      continue;
    }
    const rawPrefix = matchRustRawStringPrefix(text, i);
    if (rawPrefix) {
      const prev = i > 0 ? text[i - 1] : '';
      if (!/[A-Za-z0-9_]/.test(prev)) {
        const end = consumeRustRawString(text, rawPrefix.contentStart, rawPrefix.hashes);
        advanceTo(end);
        continue;
      }
    }
    if ((ch === 'b' || ch === 'c') && next === '"') {
      i += 2;
      while (i < text.length) {
        if (text[i] === '\\') {
          advanceTo(Math.min(i + 2, text.length));
          continue;
        }
        if (text[i] === '"') {
          i += 1;
          break;
        }
        advanceTo(i + 1);
      }
      continue;
    }
    if (ch === '"') {
      i += 1;
      while (i < text.length) {
        if (text[i] === '\\') {
          advanceTo(Math.min(i + 2, text.length));
          continue;
        }
        if (text[i] === '"') {
          i += 1;
          break;
        }
        advanceTo(i + 1);
      }
      continue;
    }
    if (ch === "'") {
      const nextIdx = consumeRustCharLiteral(text, i);
      advanceTo(nextIdx);
      continue;
    }
    advanceTo(i + 1);
  }
  return comments;
}

export function isAllowedComment(commentText, kind) {
  if (kind === 'jsdoc' || kind === 'doc') return true;
  if (URL_RE.test(commentText)) return true;
  const body = commentText.startsWith('/*')
    ? commentText.slice(2, commentText.endsWith('*/') ? -2 : undefined)
    : commentText.slice(2);
  if (DIRECTIVE_RE.test(body)) return true;
  return false;
}

export function parseUnifiedDiffAddedLines(diffText) {
  const map = new Map();
  let currentFile = null;
  let newLine = 0;
  let remOld = 0;
  let remNew = 0;
  for (const rawLine of diffText.split(/\r?\n/)) {
    if (remOld === 0 && remNew === 0 && rawLine.startsWith('+++ ')) {
      const target = rawLine.slice(4).trim().replace(/^"(.*)"$/, '$1');
      if (target === '/dev/null') {
        currentFile = null;
      } else {
        currentFile = target.replace(/^b\//, '').replace(/\\/g, '/');
      }
      continue;
    }
    if (remOld === 0 && remNew === 0 && rawLine.startsWith('@@ ')) {
      const match = /@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(rawLine);
      if (match) {
        remOld = match[2] === undefined ? 1 : Number(match[2]);
        newLine = Number(match[3]);
        remNew = match[4] === undefined ? 1 : Number(match[4]);
      }
      continue;
    }
    if (!currentFile || (remOld === 0 && remNew === 0)) continue;
    if (rawLine.startsWith('+') && remNew > 0) {
      const set = map.get(currentFile) ?? new Set();
      set.add(newLine);
      map.set(currentFile, set);
      newLine += 1;
      remNew -= 1;
    } else if (rawLine.startsWith('-') && remOld > 0) {
      remOld -= 1;
    } else if (rawLine.startsWith(' ')) {
      newLine += 1;
      if (remOld > 0) remOld -= 1;
      if (remNew > 0) remNew -= 1;
    }
  }
  return map;
}

function parseRemovedCommentTexts(diffText) {
  const removedByFile = new Map();
  let currentFile = null;
  let remOld = 0;
  let remNew = 0;
  for (const rawLine of diffText.split(/\r?\n/)) {
    if (remOld === 0 && remNew === 0 && rawLine.startsWith('+++ ')) {
      const target = rawLine.slice(4).trim().replace(/^"(.*)"$/, '$1');
      currentFile = target === '/dev/null' ? null : target.replace(/^b\//, '').replace(/\\/g, '/');
      continue;
    }
    if (remOld === 0 && remNew === 0 && rawLine.startsWith('@@ ')) {
      const match = /@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(rawLine);
      if (match) {
        remOld = match[2] === undefined ? 1 : Number(match[2]);
        remNew = match[4] === undefined ? 1 : Number(match[4]);
      }
      continue;
    }
    if (!currentFile || (remOld === 0 && remNew === 0)) continue;
    if (rawLine.startsWith('-') && remOld > 0) {
      const lineBody = rawLine.slice(1);
      const slashIdx = lineBody.indexOf('//');
      if (slashIdx >= 0) {
        const set = removedByFile.get(currentFile) ?? new Set();
        set.add(lineBody.slice(slashIdx).trim());
        removedByFile.set(currentFile, set);
      }
      remOld -= 1;
    } else if (rawLine.startsWith('+') && remNew > 0) {
      remNew -= 1;
    } else if (rawLine.startsWith(' ')) {
      if (remOld > 0) remOld -= 1;
      if (remNew > 0) remNew -= 1;
    }
  }
  return removedByFile;
}

export function shouldScanPath(relPath) {
  const normalized = relPath.replace(/\\/g, '/');
  if (EXCLUDED_EXACT.has(normalized)) return false;
  if (EXCLUDED_SUBSTRINGS.some((sub) => normalized.includes(sub))) return false;
  if (!SCAN_PREFIXES.some((prefix) => normalized.startsWith(prefix))) return false;
  return /\.(?:[cm]?[tj]sx?|rs)$/.test(normalized);
}

export function scanAddedNonUrlComments(filePath, content, addedLines, removedComments = new Set()) {
  const isRust = filePath.endsWith('.rs');
  const comments = isRust ? extractRustComments(content) : extractTsComments(filePath, content);
  const violations = [];
  let allowedUrlCount = 0;
  let allowedDocCount = 0;
  let allowedDirectiveCount = 0;

  for (const comment of comments) {
    const touchedLines = [];
    for (let ln = comment.startLine; ln <= comment.endLine; ln += 1) {
      if (addedLines.has(ln)) touchedLines.push(ln);
    }
    if (touchedLines.length === 0) continue;
    if (comment.kind === 'jsdoc' || comment.kind === 'doc') {
      allowedDocCount += 1;
      continue;
    }
    if (comment.text.startsWith('//') && removedComments.has(comment.text.trim())) {
      continue;
    }
    const bodyLines = comment.text.startsWith('/*')
      ? comment.text.slice(2, comment.text.endsWith('*/') ? -2 : undefined).split(/\r?\n/)
      : [comment.text.slice(2)];
    if (comment.startLine === comment.endLine) {
      if (URL_RE.test(comment.text)) {
        allowedUrlCount += 1;
        continue;
      }
      if (DIRECTIVE_RE.test(bodyLines[0] ?? '')) {
        allowedDirectiveCount += 1;
        continue;
      }
      const preview = comment.text.replace(/\s+/g, ' ').trim().slice(0, 100);
      violations.push({ file: filePath, line: comment.startLine, preview });
      continue;
    }
    let hasAddedNonUrl = false;
    let sawUrl = false;
    let sawDirective = false;
    for (const ln of touchedLines) {
      const textLine = bodyLines[ln - comment.startLine] ?? '';
      if (URL_RE.test(textLine)) sawUrl = true;
      else if (DIRECTIVE_RE.test(textLine)) sawDirective = true;
      else if (textLine.replace(/[\s*]/g, '').length > 0) hasAddedNonUrl = true;
    }
    if (sawUrl) allowedUrlCount += 1;
    if (sawDirective) allowedDirectiveCount += 1;
    if (hasAddedNonUrl) {
      const preview = comment.text.replace(/\s+/g, ' ').trim().slice(0, 100);
      violations.push({ file: filePath, line: touchedLines[0], preview });
    }
  }

  return { violations, allowedUrlCount, allowedDocCount, allowedDirectiveCount };
}

function collectWorkingChanges(root, baseRef) {
  const diffArgs = baseRef
    ? ['-c', 'core.quotePath=false', 'diff', '--unified=0', '--no-color', `${baseRef}...HEAD`]
    : ['-c', 'core.quotePath=false', 'diff', '--unified=0', '--no-color', 'HEAD'];
  const diffText = execFileSync('git', diffArgs, { cwd: root, encoding: 'utf8', maxBuffer: 20 * 1024 * 1024 });
  const addedMap = parseUnifiedDiffAddedLines(diffText);
  const removedMap = parseRemovedCommentTexts(diffText);
  if (!baseRef) {
    const untrackedRaw = execFileSync('git', ['-c', 'core.quotePath=false', 'ls-files', '--others', '--exclude-standard'], {
      cwd: root,
      encoding: 'utf8',
    });
    for (const rel of untrackedRaw.split(/\r?\n/).map((s) => s.trim()).filter(Boolean)) {
      const normalized = rel.replace(/\\/g, '/');
      if (!shouldScanPath(normalized)) continue;
      const abs = path.join(root, normalized);
      if (!existsSync(abs)) continue;
      const lineCount = readFileSync(abs, 'utf8').split(/\r?\n/).length;
      const set = new Set();
      for (let ln = 1; ln <= lineCount; ln += 1) set.add(ln);
      addedMap.set(normalized, set);
    }
  }
  return { addedMap, removedMap };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const strict = process.argv.includes('--strict');
  const baseIdx = process.argv.indexOf('--base');
  const baseRef = baseIdx >= 0 ? process.argv[baseIdx + 1] : undefined;
  let changes;
  try {
    changes = collectWorkingChanges(repoRoot, baseRef);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (strict) {
      console.error(`Comment policy failed (git diff unavailable): ${message}`);
      process.exit(1);
    }
    console.log(`Comment policy skipped (git diff unavailable): ${message}`);
    process.exit(0);
  }

  const allViolations = [];
  let urlTotal = 0;
  let docTotal = 0;
  let directiveTotal = 0;

  for (const [rel, lines] of [...changes.addedMap.entries()].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))) {
    if (!shouldScanPath(rel)) continue;
    const abs = path.join(repoRoot, rel);
    if (!existsSync(abs)) continue;
    const content = readFileSync(abs, 'utf8');
    const res = scanAddedNonUrlComments(rel, content, lines, changes.removedMap.get(rel));
    allViolations.push(...res.violations);
    urlTotal += res.allowedUrlCount;
    docTotal += res.allowedDocCount;
    directiveTotal += res.allowedDirectiveCount;
  }

  const mode = strict ? 'strict' : 'warn-only';
  console.log(
    `Comment policy (${mode}): ${allViolations.length} new non-URL plain comments (doc: ${docTotal}, url: ${urlTotal}, directive: ${directiveTotal}).`,
  );
  for (const v of allViolations) {
    console.log(`${v.file}:${v.line}: ${v.preview}`);
  }
  if (strict && allViolations.length > 0) {
    process.exitCode = 1;
  }
}

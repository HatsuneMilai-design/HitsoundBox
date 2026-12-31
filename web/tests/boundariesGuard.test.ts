import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  DUPLICATE_BASELINE_PATHS,
  EXACT_DUPLICATE_BASELINE,
  LEGACY_CLOUD_WEB_IMPORTS,
  LEGACY_SUPPRESSION_BUDGET,
  countRustAllowAttributes,
  runVerifyBoundaries,
} from '../../scripts/verify-boundaries.mjs';
import { countExplicitAnyFromResult, hasInlineAnyRuleDisable } from '../cloud/scripts/lint.mjs';

const tempDirs: string[] = [];
afterEach(() => {
  while (tempDirs.length) rmSync(tempDirs.pop()!, { recursive: true, force: true });
});

function makeTempRoot() {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'hsb-boundaries-'));
  tempDirs.push(dir);
  for (const rel of ['packages/shared/src', 'desktop/src', 'web/src', 'web/cloud/src']) {
    mkdirSync(path.join(dir, rel), { recursive: true });
  }
  return dir;
}

describe('P1-2/P1-4 verify-boundaries monotonic ratchet', () => {
  it('passes cleanly on the current repository', () => {
    const res = runVerifyBoundaries();
    expect(res.errors).toEqual([]);
  }, 45_000);

  it('rejects @tauri-apps side-effect imports even before another import and ignores comments', () => {
    const root = makeTempRoot();
    writeFileSync(
      path.join(root, 'packages/shared/src/bad.ts'),
      `import '@tauri-apps/api/core'; import { x } from 'ok';\nexport { x };\n`,
    );
    writeFileSync(
      path.join(root, 'packages/shared/src/commentOnly.ts'),
      `// import { invoke } from '@tauri-apps/api/core';\nexport const ok = true;\n`,
    );
    const res = runVerifyBoundaries(root);
    expect(res.errors.filter((e) => e.includes('forbidden'))).toHaveLength(1);
    expect(res.errors.some((e) => e.includes('bad.ts'))).toBe(true);
  });

  it('rejects dynamic, side-effect, and nested ../../../src/ web/cloud imports while ignoring comments', () => {
    const root = makeTempRoot();
    mkdirSync(path.join(root, 'web/cloud/src/nested'), { recursive: true });
    writeFileSync(
      path.join(root, 'web/cloud/src/nested/deepLeak.ts'),
      `import '../../../src/sideEffect';\nexport const load = () => import(('../../../src/dyn'));\n// import { ignored } from '../../../src/nope';\n`,
    );
    const res = runVerifyBoundaries(root, { duplicateBaselinePaths: [] });
    expect(res.errors.some((e) => e.includes('nested/deepLeak.ts') && e.includes('(2)'))).toBe(true);
  });

  it('enforces the full cross-end dependency direction matrix and normalized paths', () => {
    const root = makeTempRoot();
    mkdirSync(path.join(root, 'desktop/src/lib'), { recursive: true });
    mkdirSync(path.join(root, 'web/src'), { recursive: true });
    mkdirSync(path.join(root, 'web/cloud/src'), { recursive: true });
    writeFileSync(
      path.join(root, 'web/src/leak.ts'),
      `import '../../desktop/./src/lib/desktopBridge';\nimport '../cloud/src/worker';\n`,
    );
    writeFileSync(
      path.join(root, 'desktop/src/leak.ts'),
      `import '../../web/src/App';\nimport '../../web/cloud/src/worker';\n`,
    );
    writeFileSync(
      path.join(root, 'web/cloud/src/leak.ts'),
      [
        `import '@tauri-apps/api/core';`,
        `import '../../../desktop/src/lib/desktopBridge';`,
        `import { Button } from '@shared/components/ui';`,
        `import '@shared/./platform/adapter';`,
        `import '@shared//platform/adapter';`,
        `import '@shared/../../../web/src/lib/api';`,
        `import '@shared/platform/../data/changelog';`,
        `import type { ButtonProps } from '@shared/components/ui';`,
        `import type P = require('@shared/platform/adapter');`,
        `export const obj = { require() { return require('@shared/platform/adapter'); } };`,
        `export function shadow(require: (s: string) => void) { require('@shared/platform/adapter'); }`,
        `export type { ButtonProps, P };`,
        `export { Button };`,
      ].join('\n'),
    );
    const res = runVerifyBoundaries(root, { duplicateBaselinePaths: [] });
    expect(res.errors.some((e) => e.includes('web/src/leak.ts') && e.includes('desktop/./src/lib/desktopBridge'))).toBe(true);
    expect(res.errors.some((e) => e.includes('web/src/leak.ts') && e.includes('../cloud/src/worker'))).toBe(true);
    expect(res.errors.some((e) => e.includes('desktop/src/leak.ts') && e.includes('../../web/src/App'))).toBe(true);
    expect(res.errors.some((e) => e.includes('desktop/src/leak.ts') && e.includes('../../web/cloud/src/worker'))).toBe(true);
    expect(res.errors.some((e) => e.includes('web/cloud/src/leak.ts') && e.includes('@tauri-apps/api/core'))).toBe(true);
    expect(res.errors.some((e) => e.includes('web/cloud/src/leak.ts') && e.includes('desktopBridge'))).toBe(true);
    expect(res.errors.some((e) => e.includes('web/cloud/src/leak.ts') && e.includes('cross-boundary web/src imports (1)'))).toBe(true);
    expect(res.errors.filter((e) => e.includes('runtime browser-only @shared'))).toHaveLength(4);
    expect(res.errors.some((e) => e.includes('data/changelog'))).toBe(false);
  });

  it('detects both drift and new duplicates even when the total count stays unchanged', () => {
    const root = makeTempRoot();
    for (const rel of Object.keys(LEGACY_CLOUD_WEB_IMPORTS)) {
      mkdirSync(path.dirname(path.join(root, 'web/cloud', rel)), { recursive: true });
      writeFileSync(path.join(root, 'web/cloud', rel), '');
    }
    writeFileSync(path.join(root, 'desktop/src/a.ts'), 'export const a = 1;\n');
    writeFileSync(path.join(root, 'web/src/a.ts'), 'export const a = 2;\n');
    writeFileSync(path.join(root, 'desktop/src/b.ts'), 'export const b = 1;\n');
    writeFileSync(path.join(root, 'web/src/b.ts'), 'export const b = 1;\n');
    const res = runVerifyBoundaries(root, { duplicateBaselinePaths: ['a.ts'] });
    expect(res.errors.some((e) => e.includes('DRIFT DETECTED') && e.includes('"a.ts"'))).toBe(true);
    expect(res.errors.some((e) => e.includes('new desktop/src <-> web/src exact duplicate') && e.includes('"b.ts"'))).toBe(true);
  });

  it('distinguishes clean migration into packages/shared/src from drift', () => {
    const root = makeTempRoot();
    mkdirSync(path.join(root, 'packages/shared/src'), { recursive: true });
    writeFileSync(path.join(root, 'packages/shared/src/m.ts'), 'export const m = 1;\n');
    writeFileSync(path.join(root, 'desktop/src/m.ts'), "export * from '../../packages/shared/src/m';\n");
    writeFileSync(path.join(root, 'web/src/m.ts'), "export * from '../../packages/shared/src/m';\n");
    const res = runVerifyBoundaries(root, { duplicateBaselinePaths: ['m.ts'] });
    expect(res.errors.some((e) => e.includes('migrated to packages/shared/src') && e.includes('"m.ts"'))).toBe(true);
    expect(res.errors.some((e) => e.includes('DRIFT DETECTED'))).toBe(false);
    expect(EXACT_DUPLICATE_BASELINE).toBe(DUPLICATE_BASELINE_PATHS.length);
  });

  it('counts comment suppressions strictly and ignores string literals', () => {
    const root = makeTempRoot();
    const budget = LEGACY_SUPPRESSION_BUDGET['web/src'];
    const lines = Array.from({ length: budget }, () => '// eslint-disable-next-line no-console\nconsole.log(1);\n').join('');
    writeFileSync(path.join(root, 'web/src/sup.ts'), `${lines}export const note = '@ts-ignore';\n`);
    writeFileSync(path.join(root, 'web/src/jsxNote.tsx'), `export const View = () => <span>// @ts-ignore</span>;\n`);
    const res = runVerifyBoundaries(root, { duplicateBaselinePaths: [] });
    expect(res.errors.some((e) => e.includes('web/src: lint/TS suppressions'))).toBe(false);

    writeFileSync(path.join(root, 'web/src/sup2.ts'), '// @ts-expect-error test\nexport const y = 1;\n');
    const res2 = runVerifyBoundaries(root, { duplicateBaselinePaths: [] });
    expect(res2.errors.some((e) => e.includes('web/src: lint/TS suppressions'))).toBe(true);
  });

  it('tracks test/script suppressions and Rust #[allow] attributes separately while ignoring comments and raw strings', () => {
    const rustSample = [
      '// #[allow(dead_code)]',
      '/* outer /* #[allow(unused)] */ still comment */',
      'const S: &str = "#[allow(clippy::all)]";',
      'const R: &str = r#"#[allow(clippy::all)]"#;',
      "fn f<'a>(_: &'a str) {}",
      '#![allow(dead_code)]',
      '#[allow(clippy::too_many_arguments)]',
      'fn g() {}',
    ].join('\n');
    expect(countRustAllowAttributes(rustSample)).toBe(2);
    expect(countRustAllowAttributes('#[cfg_attr(debug_assertions, allow(dead_code))]\nfn x() {}')).toBe(1);
    expect(countRustAllowAttributes('# [allow(dead_code)]\nfn x() {}')).toBe(1);

    const root = makeTempRoot();
    mkdirSync(path.join(root, 'web/tests'), { recursive: true });
    mkdirSync(path.join(root, 'desktop/src-tauri/src'), { recursive: true });
    writeFileSync(path.join(root, 'web/tests/t.test.ts'), '// eslint-disable-next-line no-console\nconsole.log(1);\n');
    writeFileSync(path.join(root, 'desktop/src-tauri/src/lib.rs'), '#[allow(dead_code)]\nfn a() {}\n');
    const res = runVerifyBoundaries(root, {
      duplicateBaselinePaths: [],
      testSuppressionBudget: { 'web/tests': 0 },
      rustAllowBudget: { 'desktop/src-tauri/src': 0 },
    });
    expect(res.errors.some((e) => e.includes('web/tests: test/script lint/TS suppressions'))).toBe(true);
    expect(res.errors.some((e) => e.includes('desktop/src-tauri/src: Rust #[allow] attributes'))).toBe(true);
  });

  it('counts suppressed @typescript-eslint/no-explicit-any messages in cloud lint', () => {
    expect(
      countExplicitAnyFromResult({
        messages: [{ ruleId: '@typescript-eslint/no-explicit-any' }],
        suppressedMessages: [
          { ruleId: '@typescript-eslint/no-explicit-any' },
          { ruleId: 'no-control-regex' },
        ],
      }),
    ).toBe(2);
    expect(hasInlineAnyRuleDisable('/* eslint @typescript-eslint/no-explicit-any: "off" -- license */\nexport type T = any;')).toBe(true);
    expect(hasInlineAnyRuleDisable('export const ok = 1;')).toBe(false);
  });

  it('catches case-insensitive @TS-NOCHECK and inline eslint-off while ignoring ordinary prose', () => {
    const root = makeTempRoot();
    writeFileSync(path.join(root, 'web/src/prose.ts'), '// avoid @ts-ignore and eslint-disable\nexport const ok = 1;\n');
    const clean = runVerifyBoundaries(root, { duplicateBaselinePaths: [], suppressionBudget: { 'web/src': 0 } });
    expect(clean.errors.some((e) => e.includes('web/src: lint/TS suppressions'))).toBe(false);

    writeFileSync(path.join(root, 'web/src/bypass.ts'), '// @TS-NOCHECK\n/* eslint @typescript-eslint/no-explicit-any: "off" */\nexport const x = 1;\n');
    const blocked = runVerifyBoundaries(root, { duplicateBaselinePaths: [], suppressionBudget: { 'web/src': 0 } });
    expect(blocked.errors.some((e) => e.includes('web/src: lint/TS suppressions (2)'))).toBe(true);
  });

  it('rejects runtime circular dependencies inside packages/shared/src', () => {
    const root = makeTempRoot();
    writeFileSync(path.join(root, 'packages/shared/src/a.ts'), "import { b } from './b';\nexport const a = () => b();\n");
    writeFileSync(path.join(root, 'packages/shared/src/b.ts'), "import { a } from './a';\nexport const b = () => a();\n");
    const res = runVerifyBoundaries(root, { duplicateBaselinePaths: [] });
    expect(res.sharedCycleCount).toBe(1);
    expect(res.errors.some((e) => e.includes('runtime circular dependency') && e.includes('a.ts') && e.includes('b.ts'))).toBe(true);
  });

  it('allows type-only circular dependencies inside packages/shared/src', () => {
    const root = makeTempRoot();
    writeFileSync(path.join(root, 'packages/shared/src/a.ts'), "import type { B } from './b';\nexport interface A { b?: B }\nexport const a = 1;\n");
    writeFileSync(path.join(root, 'packages/shared/src/b.ts'), "import type { A } from './a';\nexport interface B { a?: A }\nexport const b = 2;\n");
    const res = runVerifyBoundaries(root, { duplicateBaselinePaths: [] });
    expect(res.sharedCycleCount).toBe(0);
    expect(res.errors.some((e) => e.includes('runtime circular dependency'))).toBe(false);
  });

  it('detects circular dependencies resolved via .js specifiers inside packages/shared/src', () => {
    const root = makeTempRoot();
    writeFileSync(path.join(root, 'packages/shared/src/a.ts'), "import './b.js';\nexport const a = 1;\n");
    writeFileSync(path.join(root, 'packages/shared/src/b.ts'), "import './a.js';\nexport const b = 2;\n");
    const res = runVerifyBoundaries(root, { duplicateBaselinePaths: [] });
    expect(res.sharedCycleCount).toBe(1);
    expect(res.errors.some((e) => e.includes('runtime circular dependency') && e.includes('a.ts') && e.includes('b.ts'))).toBe(true);
  });

  it('ignores non-executing Vite asset query imports in shared cycle detection', () => {
    const root = makeTempRoot();
    writeFileSync(path.join(root, 'packages/shared/src/a.ts'), "import text from './b.ts?raw';\nexport { text };\n");
    writeFileSync(path.join(root, 'packages/shared/src/b.ts'), "import './a';\nexport const b = 2;\n");
    const res = runVerifyBoundaries(root, { duplicateBaselinePaths: [] });
    expect(res.sharedCycleCount).toBe(0);
    expect(res.errors.some((e) => e.includes('runtime circular dependency'))).toBe(false);
  });

  it('ignores lazy dynamic import() edges in shared cycle detection', () => {
    const root = makeTempRoot();
    writeFileSync(path.join(root, 'packages/shared/src/a.ts'), "export const load = () => import('./b');\n");
    writeFileSync(path.join(root, 'packages/shared/src/b.ts'), "import './a';\nexport const b = 2;\n");
    const res = runVerifyBoundaries(root, { duplicateBaselinePaths: [] });
    expect(res.sharedCycleCount).toBe(0);
    expect(res.errors.some((e) => e.includes('runtime circular dependency'))).toBe(false);
  });
});

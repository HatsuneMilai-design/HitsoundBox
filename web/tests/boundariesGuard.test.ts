import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  EXACT_DUPLICATE_BASELINE,
  LEGACY_CLOUD_WEB_IMPORTS,
  LEGACY_SUPPRESSION_BUDGET,
  runVerifyBoundaries,
} from '../../scripts/verify-boundaries.mjs';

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
  }, 15_000);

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
    expect(res.errors.filter((e) => e.includes('forbidden desktop-only import'))).toHaveLength(1);
    expect(res.errors.some((e) => e.includes('bad.ts'))).toBe(true);
  });

  it('rejects dynamic, side-effect, and nested ../../../src/ web/cloud imports while ignoring comments', () => {
    const root = makeTempRoot();
    mkdirSync(path.join(root, 'web/cloud/src/nested'), { recursive: true });
    writeFileSync(
      path.join(root, 'web/cloud/src/nested/deepLeak.ts'),
      `import '../../../src/sideEffect';\nexport const load = () => import(('../../../src/dyn'));\n// import { ignored } from '../../../src/nope';\n`,
    );
    const res = runVerifyBoundaries(root);
    expect(res.errors.some((e) => e.includes('nested/deepLeak.ts') && e.includes('(2)'))).toBe(true);
  });

  it('rejects desktop/src <-> web/src duplicate count above baseline', () => {
    const root = makeTempRoot();
    for (const rel of Object.keys(LEGACY_CLOUD_WEB_IMPORTS)) {
      mkdirSync(path.dirname(path.join(root, 'web/cloud', rel)), { recursive: true });
      writeFileSync(path.join(root, 'web/cloud', rel), '');
    }
    for (let i = 0; i < EXACT_DUPLICATE_BASELINE + 1; i += 1) {
      const code = `export const v = ${i};\n`;
      writeFileSync(path.join(root, `desktop/src/dup${i}.ts`), code);
      writeFileSync(path.join(root, `web/src/dup${i}.ts`), code);
    }
    const res = runVerifyBoundaries(root);
    expect(res.errors.some((e) => e.includes('exact duplicates') && e.includes('exceed baseline'))).toBe(true);
  });

  it('counts comment suppressions strictly and ignores string literals', () => {
    const root = makeTempRoot();
    const budget = LEGACY_SUPPRESSION_BUDGET['web/src'];
    const lines = Array.from({ length: budget }, () => '// eslint-disable-next-line no-console\nconsole.log(1);\n').join('');
    writeFileSync(path.join(root, 'web/src/sup.ts'), `${lines}export const note = '@ts-ignore';\n`);
    writeFileSync(path.join(root, 'web/src/jsxNote.tsx'), `export const View = () => <span>// @ts-ignore</span>;\n`);
    const res = runVerifyBoundaries(root);
    expect(res.errors.some((e) => e.includes('web/src: lint/TS suppressions'))).toBe(false);

    writeFileSync(path.join(root, 'web/src/sup2.ts'), '// @ts-expect-error test\nexport const y = 1;\n');
    const res2 = runVerifyBoundaries(root);
    expect(res2.errors.some((e) => e.includes('web/src: lint/TS suppressions'))).toBe(true);
  });
});

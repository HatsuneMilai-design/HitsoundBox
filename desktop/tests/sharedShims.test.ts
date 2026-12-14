import { execFileSync } from 'node:child_process';
import { copyFileSync, cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { verifySharedShims } from '../../scripts/verify-shared-shims.mjs';

const fixtures: string[] = [];
afterEach(() => {
  for (const root of fixtures.splice(0)) rmSync(root, { recursive: true, force: true });
});

function fixture(source = 'export const value = 1;', rel = 'lib/value.ts') {
  const root = mkdtempSync(path.join(tmpdir(), 'shared-shims-'));
  fixtures.push(root);
  const shared = path.join(root, 'packages/shared/src', rel);
  mkdirSync(path.dirname(shared), { recursive: true });
  writeFileSync(shared, source);
  for (const app of ['desktop', 'web']) {
    const shim = path.join(root, app, 'src', rel);
    const isCss = rel.endsWith('.css');
    const target = path.relative(path.dirname(shim), isCss ? shared : shared.replace(/\.tsx?$/, '')).split(path.sep).join('/');
    mkdirSync(path.dirname(shim), { recursive: true });
    writeFileSync(shim, isCss ? `@import '${target}';` : `export * from '${target}';`);
  }
  return root;
}

describe('verifySharedShims', () => {
  it.each(['web', 'desktop'])('runs the CLI with only the %s client dependencies installed', installed => {
    const root = fixture();
    const scripts = path.join(root, 'scripts');
    mkdirSync(scripts);
    for (const name of ['verify-shared-shims.mjs', 'vite-shared-deps-plugin.mts']) {
      copyFileSync(path.resolve(__dirname, '../../scripts', name), path.join(scripts, name));
    }
    const require = createRequire(import.meta.url);
    const compiler = path.dirname(require.resolve('typescript/package.json'));
    const modules = path.join(root, installed, 'node_modules');
    mkdirSync(modules);
    cpSync(compiler, path.join(modules, 'typescript'), { recursive: true });
    // Start a fresh Node process so the test runner cannot supply its already loaded TypeScript.
    const output = execFileSync(process.execPath, [path.join(scripts, 'verify-shared-shims.mjs')], {
      cwd: root, env: { ...process.env, NODE_PATH: '' }, encoding: 'utf8',
    });
    expect(output).toContain('Verified 1 shared modules in desktop and web.');
  });

  it('checks both app shims for every migrated module in the repository', () => {
    expect(verifySharedShims()).toBeGreaterThanOrEqual(155);
  });

  it('rejects a drifted implementation even when it exports the same value', () => {
    const root = fixture();
    expect(verifySharedShims(root)).toBe(1);
    writeFileSync(path.join(root, 'web/src/lib/value.ts'), 'export const value = 1;');
    expect(() => verifySharedShims(root)).toThrow(/web\/src\/lib\/value\.ts/);
  });

  it.each(["export * from '@/private';", "void import('@/private');"])(
    'rejects a shared module with a client alias in %s', (source) => {
      expect(() => verifySharedShims(fixture(source))).toThrow(/@\/private/);
    },
  );

  it('requires both clients to forward a default export', () => {
    const root = fixture('export default 1;');
    expect(() => verifySharedShims(root)).toThrow(/lib\/value\.ts/);
  });

  it('accepts npm package names, scoped packages and package subpaths in shared source', () => {
    const root = fixture("import 'zustand'; import '@radix-ui/react-slot'; import 'react/jsx-runtime';");
    expect(verifySharedShims(root)).toBe(1);
  });

  it('requires TSX shims to forward the default component as well as named exports', () => {
    const rel = 'ui/View.tsx';
    const root = fixture('export default function View() { return <div />; }', rel);
    expect(() => verifySharedShims(root)).toThrow(/desktop\/src\/ui\/View\.tsx/);
    for (const app of ['desktop', 'web']) {
      const target = '../../../packages/shared/src/ui/View';
      writeFileSync(path.join(root, app, 'src', rel), `export * from '${target}';\nexport { default } from '${target}';`);
    }
    expect(verifySharedShims(root)).toBe(1);
  });

  it('requires each CSS shim to contain only the import of the shared stylesheet', () => {
    const rel = 'ui/panel.css';
    const root = fixture('.panel { display: grid; }', rel);
    expect(verifySharedShims(root)).toBe(1);
    writeFileSync(path.join(root, 'web/src', rel), "@import '../../../packages/shared/src/ui/panel.css';\n.panel {}");
    expect(() => verifySharedShims(root)).toThrow(/web\/src\/ui\/panel\.css/);
  });

  it('allows the isolatedModules marker on side-effect worklet shims', () => {
    const rel = 'lib/audio/peakLimiterProcessor.ts';
    const root = fixture('void 0;', rel);
    for (const app of ['desktop', 'web']) {
      writeFileSync(path.join(root, app, 'src', rel),
        "import '../../../../packages/shared/src/lib/audio/peakLimiterProcessor';\nexport {};");
    }
    expect(verifySharedShims(root)).toBe(1);
  });
});

it('rejects unresolved relative module imports', () => {
  expect(() => verifySharedShims(fixture("import './missing';"))).toThrow(/missing/);
});

it('validates the imports of the platform adapter even though it needs no app shim', () => {
  const root = fixture();
  const dir = path.join(root, 'packages/shared/src/platform');
  mkdirSync(dir);
  writeFileSync(path.join(dir, 'adapter.ts'), "import './missing';");
  expect(() => verifySharedShims(root)).toThrow(/missing/);
});

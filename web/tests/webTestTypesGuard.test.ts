import { describe, expect, it } from 'vitest';
import {
  runVerifyWebTestTypes,
  type CollectedWebTestDiagnostics,
} from '../../scripts/verify-web-test-types.mjs';

function makeCollected(overrides: Partial<CollectedWebTestDiagnostics> = {}): CollectedWebTestDiagnostics {
  return {
    totalFiles: 2,
    uncovered: [],
    overlapped: [],
    counts: new Map<string, number>(),
    samples: new Map<string, string[]>(),
    ...overrides,
  };
}

describe('verify-web-test-types split ratchet', () => {
  it('passes cleanly on the current repository with full web/tests coverage', () => {
    const res = runVerifyWebTestTypes();
    expect(res.errors).toEqual([]);
    expect(res.totalFiles).toBeGreaterThan(450);
  }, 90_000);

  it('rejects new diagnostics in clean files and budget increases in legacy files', () => {
    const collected = makeCollected({
      counts: new Map([
        ['web/tests/clean.test.ts', 1],
        ['web/tests/legacy.test.ts', 3],
      ]),
      samples: new Map([
        ['web/tests/clean.test.ts', ['[browser] L1 TS2322: bad']],
        ['web/tests/legacy.test.ts', ['[browser] L2 TS2304: missing']],
      ]),
    });
    const res = runVerifyWebTestTypes(undefined, {
      baseline: { 'web/tests/legacy.test.ts': 2 },
      collected,
    });
    expect(res.errors.some((e) => e.includes('clean.test.ts') && e.includes('new TS diagnostics'))).toBe(true);
    expect(res.errors.some((e) => e.includes('legacy.test.ts') && e.includes('exceed baseline'))).toBe(true);
  });

  it('rejects stale baseline entries, uncovered files, and overlapped files', () => {
    const collected = makeCollected({
      uncovered: ['web/tests/orphan.test.ts'],
      overlapped: ['web/tests/both.test.ts'],
    });
    const res = runVerifyWebTestTypes(undefined, {
      baseline: { 'web/tests/gone.test.ts': 1 },
      collected,
    });
    expect(res.errors.some((e) => e.includes('orphan.test.ts') && e.includes('not covered'))).toBe(true);
    expect(res.errors.some((e) => e.includes('both.test.ts') && e.includes('both'))).toBe(true);
    expect(res.errors.some((e) => e.includes('gone.test.ts') && e.includes('stale entry'))).toBe(true);
  });
});

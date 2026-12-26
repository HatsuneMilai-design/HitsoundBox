import { describe, expect, it } from 'vitest';
import {
  extractRustComments,
  parseUnifiedDiffAddedLines,
  scanAddedNonUrlComments,
} from '../../scripts/verify-comment-policy.mjs';

describe('verify-comment-policy incremental AST guard', () => {
  it('flags added TS plain comments while ignoring legacy lines, URLs, JSDoc, directives, strings, and JSX text', () => {
    const code = [
      '// legacy plain comment',
      '/** jsdoc allowed */',
      '// https://example.com/issue/1',
      '// @ts-expect-error allowed directive',
      '// eslint-disable-next-line no-console',
      '// @vitest-environment jsdom',
      '/* @__PURE__ */',
      'const s = "// not a comment";',
      'export const View = () => <span>// not a comment</span>;',
      '// new plain comment',
      'const x = 1; /* block plain comment */',
      'export { s, x };',
    ].join('\n');
    const added = new Set([2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
    const res = scanAddedNonUrlComments('web/src/sample.tsx', code, added);
    expect(res.violations).toHaveLength(2);
    expect(res.violations[0]?.line).toBe(10);
    expect(res.violations[1]?.line).toBe(11);
    expect(res.allowedDocCount).toBe(1);
    expect(res.allowedUrlCount).toBe(1);
    expect(res.allowedDirectiveCount).toBe(4);
  });

  it('handles Rust raw strings, lifetimes, nested block comments, doc comments, and URLs', () => {
    const rust = [
      "fn f<'a>(x: &'a str) -> &'static str {",
      '  let a = r#"// not a comment"#;',
      '  let b = br##"/* also not */"##;',
      '  /* outer /* inner */ still comment */',
      '  /// doc comment',
      '  //! inner doc',
      '  // https://github.com/rust-lang/rust',
      '  // plain rust comment',
      '  let _ = (x, a, b);',
      '  "ok"',
      '}',
    ].join('\n');
    const comments = extractRustComments(rust);
    expect(comments.map((c) => [c.startLine, c.kind])).toEqual([
      [4, 'plain'],
      [5, 'doc'],
      [6, 'doc'],
      [7, 'plain'],
      [8, 'plain'],
    ]);
    const res = scanAddedNonUrlComments('desktop/src-tauri/src/lib.rs', rust, new Set([1, 2, 3, 4, 5, 6, 7, 8]));
    expect(res.violations.map((v) => v.line)).toEqual([4, 8]);
    expect(res.allowedDocCount).toBe(2);
    expect(res.allowedUrlCount).toBe(1);
  });

  it('parses multi-hunk unified diffs accurately including deleted-only hunks', () => {
    const diff = [
      'diff --git a/web/src/a.ts b/web/src/a.ts',
      '--- a/web/src/a.ts',
      '+++ b/web/src/a.ts',
      '@@ -5,2 +5,0 @@',
      '-old1',
      '-old2',
      '@@ -10,0 +11,3 @@',
      '+line11',
      '+line12',
      '+line13',
      '@@ -20 +23 @@',
      '-old20',
      '+line23',
    ].join('\n');
    const map = parseUnifiedDiffAddedLines(diff);
    expect([...(map.get('web/src/a.ts') ?? [])]).toEqual([11, 12, 13, 23]);
  });

  it('does not confuse +++i; with diff headers and rejects prose disguised as directives or borrowed URLs', () => {
    const incDiff = [
      '+++ b/web/src/a.ts',
      '@@ -0,0 +1,2 @@',
      '+++i;',
      '+// new',
    ].join('\n');
    expect([...(parseUnifiedDiffAddedLines(incDiff).get('web/src/a.ts') ?? [])]).toEqual([1, 2]);
    expect(scanAddedNonUrlComments('web/src/a.ts', '// retry after license check\n', new Set([1])).violations).toHaveLength(1);
    expect(scanAddedNonUrlComments('web/src/a.ts', '// docs for eslint-disable-next-line\n', new Set([1])).violations).toHaveLength(1);
    expect(scanAddedNonUrlComments('web/src/a.ts', '/* https://example.org\n * added prose\n */', new Set([2])).violations).toHaveLength(1);
    expect(scanAddedNonUrlComments('web/src/a.ts', '// https://?\n', new Set([1])).violations).toHaveLength(1);
    expect(scanAddedNonUrlComments('web/src/a.ts', 'const v = 2; // legacy\n', new Set([1]), new Set(['// legacy'])).violations).toHaveLength(0);
  });
});

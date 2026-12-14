// Tailwind 3 → 4 迁移（2026-10-08，消除开发工具链 npm audit 漏洞）的外观守护：
// v4 默认调色板改为 oklch，amber / emerald / red 等色阶与 v3 差异明显（单通道最多差 52）。
// src/index.css 的 @theme 把项目用到的色阶钉回 v3 的 sRGB 值；这里保证新用到的色阶也同样钉住，
// 否则页面会混用两套调色板。

import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = path.resolve(__dirname, '..');
const PALETTE =
  'slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose';

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const abs = path.join(dir, name);
    if (statSync(abs).isDirectory()) return sourceFiles(abs);
    return /\.(?:[jt]sx?)$/.test(name) ? [abs] : [];
  });
}

describe('Tailwind 主题', () => {
  const css = readFileSync(path.join(ROOT, 'src/index.css'), 'utf8');

  it('src 里用到的调色板色阶都在 @theme 里钉成 v3 色值', () => {
    const used = new Set<string>();
    const re = new RegExp(`\\b(?:[a-z]+-)+?(${PALETTE})-(50|[1-9]00|950)\\b`, 'g');
    const sources = ['src', '../packages/shared/src'].flatMap(dir => sourceFiles(path.join(ROOT, dir)));
    for (const file of sources) {
      for (const m of readFileSync(file, 'utf8').matchAll(re)) used.add(`${m[1]}-${m[2]}`);
    }
    expect(used.size).toBeGreaterThan(0);
    const missing = [...used].filter((c) => !new RegExp(`--color-${c}:\\s*#[0-9a-f]{6};`).test(css)).sort();
    expect(missing).toEqual([]);
  });

  it('沿用 v3 的默认字体栈与绝对行高（v4.3 默认值会改变中文回退字体和继承行高）', () => {
    expect(css).toMatch(/--font-sans:\s*ui-sans-serif, system-ui, sans-serif/);
    expect(css).toMatch(/--text-xs--line-height: 1rem;/);
    expect(css).toMatch(/--text-sm--line-height: 1\.25rem;/);
  });

  it('扫描入口 HTML、应用源码与共享组件', () => {
    expect(css).toMatch(/@import 'tailwindcss' source\(none\);/);
    expect(css).toContain("@source '../index.html';");
    expect(css).toContain("@source '../src/**/*.{js,ts,jsx,tsx}';");
    expect(css).toContain("@source '../../packages/shared/src/**/*.{js,ts,jsx,tsx}';");
  });
});

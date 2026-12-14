// 加载动画与标签页图标的静态资源（2026-10-09）：index.html 第一帧就有加载遮罩（纯 HTML + CSS，CSP 不允许内联脚本）；
// 脚本没接管时 CSS 自己兜底隐藏；标签页图标是本站 SVG（不含脚本 / 外链）。

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { TRANSITION_TIMINGS } from '@/lib/pageTransition';

const root = resolve(__dirname, '..');
const html = readFileSync(resolve(root, 'index.html'), 'utf8');
const favicon = readFileSync(resolve(root, 'public/favicon.svg'), 'utf8');

describe('index.html 加载遮罩', () => {
  it('第一帧就盖着：#page-loader 初始 data-phase="holding"，带读屏提示', () => {
    expect(html).toMatch(/<div id="page-loader"[^>]*data-phase="holding"/);
    expect(html).toMatch(/id="page-loader"[^>]*role="status"/);
  });

  it('没有内联脚本（CSP script-src 不含 unsafe-inline）；入口仍是外链模块', () => {
    const scripts = [...html.matchAll(/<script\b([^>]*)>/g)].map((m) => m[1]);
    expect(scripts.length).toBeGreaterThan(0);
    for (const attrs of scripts) expect(attrs).toMatch(/\bsrc=/);
  });

  it('脚本没接管（没打上 data-js）时 CSS 兜底：一段时间后自己隐藏，不会永远遮住', () => {
    expect(html).toMatch(/#page-loader:not\(\[data-js\]\)/);
    expect(html).toContain('pl-failsafe');
  });

  it('扁平化风格（用户要求）：纯色 + 硬边几何，没有渐变、阴影、发光、模糊', () => {
    const css = html.slice(html.indexOf('<style>'), html.indexOf('</style>'));
    expect(css).not.toMatch(/linear-gradient|radial-gradient|conic-gradient|box-shadow|text-shadow|filter\s*:|blur\(/);
  });

  it('减少动态效果时降级', () => {
    expect(html).toContain('prefers-reduced-motion');
  });

  it('淡入 / 淡出时长与控制器一致（CSS 变量缺省值）', () => {
    expect(html).toContain(`--pl-enter:${TRANSITION_TIMINGS.enterMs}ms`);
    expect(html).toContain(`--pl-leave:${TRANSITION_TIMINGS.leaveMs}ms`);
  });
});

describe('标签页图标', () => {
  it('index.html 引用本站 SVG 图标', () => {
    expect(html).toMatch(/<link rel="icon" type="image\/svg\+xml" href="\/favicon\.svg\?v=5"\s*\/?>/);
  });

  it('扁平化：图标不用渐变 / 滤镜', () => {
    expect(favicon).not.toMatch(/Gradient|<filter|opacity=/);
  });

  it('SVG 不含脚本、事件属性、外部引用', () => {
    expect(favicon).toMatch(/^<svg[^>]+xmlns="http:\/\/www\.w3\.org\/2000\/svg"/);
    expect(favicon).not.toMatch(/<script|\son\w+=|href="http|xlink:href="http|<foreignObject/i);
  });
});

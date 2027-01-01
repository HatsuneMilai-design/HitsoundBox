import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { CollapsePanel, PlayPauseMorphIcon, SurfaceCard } from '../../packages/shared/src/components/ui/motion';
import { playPauseMorphFrame } from '../../packages/shared/src/components/ui/playPauseMorph';

const repoRoot = new URL('../../', import.meta.url);

describe('全站统一动效层 motion.css 双端一致与护栏', () => {
  const desktopMotion = readFileSync(new URL('desktop/src/styles/motion.css', repoRoot), 'utf8');
  const webMotion = readFileSync(new URL('web/src/styles/motion.css', repoRoot), 'utf8');
  const sharedMotion = readFileSync(new URL('packages/shared/src/styles/motion.css', repoRoot), 'utf8');
  const desktopLazer = readFileSync(new URL('desktop/src/styles/lazer.css', repoRoot), 'utf8');
  const webLazer = readFileSync(new URL('web/src/styles/lazer.css', repoRoot), 'utf8');
  const webVite = readFileSync(new URL('web/vite.config.ts', repoRoot), 'utf8');
  const desktopVite = readFileSync(new URL('desktop/vite.config.ts', repoRoot), 'utf8');

  it('双端 motion.css 保持完全一致并由 lazer.css 引入', async () => {
    const { hasActiveMotionImport } = await import('../../scripts/verify-ui-library.mjs');
    expect(desktopMotion).toBe(webMotion);
    expect(webMotion).toContain("@import '../../../packages/shared/src/styles/motion.css';");
    expect(hasActiveMotionImport(desktopLazer)).toBe(true);
    expect(hasActiveMotionImport(webLazer)).toBe(true);
    expect(hasActiveMotionImport("/* @import './motion.css'; */")).toBe(false);
    expect(hasActiveMotionImport(`a{content:"@import './motion.css';"}`)).toBe(false);
    expect(hasActiveMotionImport(`body{} @import './motion.css';`)).toBe(false);
    expect(hasActiveMotionImport(`@import url('./motion.css');`)).toBe(true);
    expect(hasActiveMotionImport(`@import url(./motion.css);`)).toBe(true);
    expect(hasActiveMotionImport(`@import "foo;bar.css"; @import './motion.css';`)).toBe(true);
    expect(hasActiveMotionImport(`@import "foo;@import './motion.css';bar.css";`)).toBe(false);
  });

  it('入场关键帧终点恢复 transform: none，避免永久包含块劫持页面内 position: fixed 遮罩', () => {
    const keyframeMatch = /@keyframes\s+hsb-motion-fade-up\s*\{([\s\S]*?\}\s*)\}/.exec(sharedMotion);
    expect(keyframeMatch).not.toBeNull();
    const toBlock = /\bto\s*\{([\s\S]*?)\}/.exec(keyframeMatch![1]);
    expect(toBlock).not.toBeNull();
    expect(toBlock![1]).toMatch(/transform:\s*none\s*;/);
    expect(toBlock![1]).not.toContain('translate3d');
  });

  it('卡片发光规则同步排除虚拟列表 .hsb-bml-list *，且折叠与入场动画严格遵守 data-motion=none、减弱动态与性能模式', () => {
    // 提取所有 :where(...hsb-motion-card...) 选择器块，确保每个都排除 .hsb-bml-list *
    const cardSelectors = sharedMotion.match(/:where\(\s*\.hsb-motion-card[\s\S]*?\):not\([^)]*\)/g) ?? [];
    expect(cardSelectors.length).toBeGreaterThanOrEqual(3);
    for (const sel of cardSelectors) {
      expect(sel).toContain('.hsb-bml-list *');
    }
    expect(sharedMotion).toMatch(/\.hsb-motion-collapse\[data-motion='none'\][\s\S]*?transition:\s*none/);
    expect(sharedMotion).toMatch(/@media\s*\(prefers-reduced-motion:\s*reduce\)[\s\S]*?\.hsb-motion-collapse[\s\S]*?transition:\s*none/);
    expect(sharedMotion).toMatch(/:root\[data-performance-mode='true'\][\s\S]*?animation:\s*none/);
  });

  it('CollapsePanel 关闭态挂载 inert 防止隐藏控件进入 Tab 顺序，展开态移除 inert', () => {
    const closedHtml = renderToStaticMarkup(
      createElement(CollapsePanel, { open: false, disableMotion: true }, createElement('button', null, 'hidden')),
    );
    const openHtml = renderToStaticMarkup(
      createElement(CollapsePanel, { open: true }, createElement('button', null, 'shown')),
    );
    expect(closedHtml).toContain('inert=""');
    expect(closedHtml).toContain('data-motion="none"');
    expect(openHtml).not.toContain('inert');
  });

  it('双端 Vite manualChunks 将共享 UI 原语归入 app-core，防止 editor-midi 反向吞并导致首屏预加载编辑器', () => {
    expect(webVite).toContain('/components/ui/');
    expect(desktopVite).toContain('/components/ui/');
  });

  it('rejects native select elements but accepts AppSelect and JSX comments', async () => {
    const { scanUiSourceViolations } = await import('../../scripts/verify-ui-library.mjs');
    const source = '<><select /><select><option /></select><AppSelect />{/* <select /> */}</>';
    expect(scanUiSourceViolations('web/src/Foo.tsx', source)).toMatchObject([
      { message: 'Use AppSelect' }, { message: 'Use AppSelect' },
    ]);
  });

  it('verify-ui-library AST 门禁拦截裸调 confirm/globalThis.prompt、静态 spread range 与 shared/ui 非豁免文件，同时放行局部同名函数', async () => {
    const { scanUiSourceViolations } = await import('../../scripts/verify-ui-library.mjs');
    expect(scanUiSourceViolations('web/src/Foo.tsx', `confirm('del'); globalThis.prompt('name');`)).toHaveLength(2);
    expect(scanUiSourceViolations('web/src/Foo.tsx', `const confirm = (x: string) => true; confirm('ok');`)).toHaveLength(0);
    expect(scanUiSourceViolations('web/src/Foo.tsx', `export const X = () => <input {...{ type: 'range' }} />;`)).toHaveLength(1);
    expect(scanUiSourceViolations('packages/shared/src/components/ui/button.tsx', `window.alert('no'); export const R = () => <input type="range" />;`)).toHaveLength(2);
    expect(scanUiSourceViolations('packages/shared/src/components/ui/hsb-slider-view.tsx', `export const R = () => <input type="range" />;`)).toHaveLength(0);
    expect(scanUiSourceViolations('web/src/Foo.tsx', `export const C = () => <input type="checkbox" />;`)).toHaveLength(1);
    expect(scanUiSourceViolations('web/src/Foo.tsx', `export const C = () => <input {...{ type: 'checkbox' }} />;`)).toHaveLength(1);
    expect(scanUiSourceViolations('packages/shared/src/components/ui/hsb-checkbox.tsx', `export const C = () => <input type="checkbox" />;`)).toHaveLength(0);
    expect(scanUiSourceViolations('web/src/Foo.tsx', `export const S = () => <button role="switch" />;`)).toHaveLength(1);
    expect(scanUiSourceViolations('packages/shared/src/components/ui/hsb-switch.tsx', `export const S = () => <button role="switch" />;`)).toHaveLength(0);
  });

  it('A29: verify-ui-library AST 门禁拦截 <Input type="range|checkbox"> 及解构/强转原生弹窗', async () => {
    const { scanUiSourceViolations } = await import('../../scripts/verify-ui-library.mjs');
    expect(scanUiSourceViolations('web/src/Foo.tsx', `export const R = () => <Input type="range" />;`)).toMatchObject([
      { message: 'Use HsbSlider or HsbSliderField' },
    ]);
    expect(scanUiSourceViolations('web/src/Foo.tsx', `export const C = () => <Input type="checkbox" />;`)).toMatchObject([
      { message: 'Use HsbCheckbox' },
    ]);
    expect(scanUiSourceViolations('web/src/Foo.tsx', `export const S = () => <Input {...{ type: 'range' }} />;`)).toMatchObject([
      { message: 'Use HsbSlider or HsbSliderField' },
    ]);
    expect(scanUiSourceViolations('web/src/Foo.tsx', `(window as any).alert('hi');`)).toMatchObject([
      { message: 'Use alertDialog' },
    ]);
    expect(scanUiSourceViolations('web/src/Foo.tsx', `(globalThis as unknown as Window)['confirm']('del');`)).toMatchObject([
      { message: 'Use confirmDialog' },
    ]);
    expect(scanUiSourceViolations('web/src/Foo.tsx', `const { prompt } = window; prompt('x');`)).toMatchObject([
      { message: 'Use promptDialog' },
    ]);
    expect(scanUiSourceViolations('web/src/Foo.tsx', `const { alert: a } = (globalThis as any); a('x');`)).toMatchObject([
      { message: 'Use alertDialog' },
    ]);
    expect(scanUiSourceViolations('web/src/Foo.tsx', `const fn = window.confirm; fn('x');`)).toMatchObject([
      { message: 'Use confirmDialog' },
    ]);
  });

  it('P0-4: verify-ui-library 拦截常量间接属性/spread、裸全局弹窗别名与 createElement 绕过，并放行安全用法', async () => {
    const { scanUiSourceViolations } = await import('../../scripts/verify-ui-library.mjs');
    expect(scanUiSourceViolations('web/src/Foo.tsx', `const t = 'range'; export const A = () => <input type={t} />;`)).toMatchObject([
      { message: 'Use HsbSlider or HsbSliderField' },
    ]);
    expect(scanUiSourceViolations('web/src/Foo.tsx', `const props = { type: 'checkbox' }; export const B = () => <input {...props} />;`)).toMatchObject([
      { message: 'Use HsbCheckbox' },
    ]);
    expect(scanUiSourceViolations('web/src/Foo.tsx', `const props = { role: 'switch' }; export const C = () => <button {...props} />;`)).toMatchObject([
      { message: 'Use HsbSwitch' },
    ]);
    expect(scanUiSourceViolations('web/src/Foo.tsx', `const ask = confirm; ask('ok?');`)).toMatchObject([
      { message: 'Use confirmDialog' },
    ]);
    expect(scanUiSourceViolations('web/src/Foo.tsx', `let f: typeof alert; f = alert; f('hi');`)).toMatchObject([
      { message: 'Use alertDialog' },
    ]);
    expect(scanUiSourceViolations('web/src/Foo.tsx', `React.createElement('select');`)).toMatchObject([
      { message: 'Use AppSelect' },
    ]);
    expect(scanUiSourceViolations('web/src/Foo.tsx', `createElement('input', { type: 'range' });`)).toMatchObject([
      { message: 'Use HsbSlider or HsbSliderField' },
    ]);
    expect(scanUiSourceViolations('web/src/Foo.tsx', `React.createElement('button', { role: 'switch' });`)).toMatchObject([
      { message: 'Use HsbSwitch' },
    ]);
    // 交叉验证补齐的 5 项边界（简写 spread / React 别名 / 成员赋值别名 / 非 React 同名函数 / 词法作用域链）
    expect(scanUiSourceViolations('web/src/Foo.tsx', `const type = 'range'; export const A = () => <input {...{ type }} />;`)).toMatchObject([
      { message: 'Use HsbSlider or HsbSliderField' },
    ]);
    expect(scanUiSourceViolations('web/src/Foo.tsx', `import { createElement as h } from 'react'; h('select');`)).toMatchObject([
      { message: 'Use AppSelect' },
    ]);
    expect(scanUiSourceViolations('web/src/Foo.tsx', `let ask: typeof window.confirm; ask = window.confirm; ask('ok');`)).toMatchObject([
      { message: 'Use confirmDialog' },
    ]);
    expect(scanUiSourceViolations('web/src/Foo.tsx', `const t = 'range', a = t; { const t = 'text'; console.log(<input type={a} />); }`)).toMatchObject([
      { message: 'Use HsbSlider or HsbSliderField' },
    ]);
    // 安全用法放行（含局部变量遮蔽与非 React 同名 createElement）
    expect(scanUiSourceViolations('web/src/Foo.tsx', `const t = 'text'; export const A = () => <input type={t} />;`)).toHaveLength(0);
    expect(scanUiSourceViolations('web/src/Foo.tsx', `const confirm = () => true; const ask = confirm; ask();`)).toHaveLength(0);
    expect(scanUiSourceViolations('web/src/Foo.tsx', `React.createElement('div', { role: 'button' });`)).toHaveLength(0);
    expect(scanUiSourceViolations('web/src/Foo.tsx', `const t = 'range'; { let t = 'text'; console.log(<input type={t} />); }`)).toHaveLength(0);
    expect(scanUiSourceViolations('web/src/Foo.tsx', `const createElement = (s: string) => s; createElement('select');`)).toHaveLength(0);
    expect(scanUiSourceViolations('web/src/Foo.tsx', `const w = window; w.confirm('x');`)).toMatchObject([
      { message: 'Use confirmDialog' },
    ]);
    expect(scanUiSourceViolations('web/src/Foo.tsx', `const t = 'confirm'; window[t]('x');`)).toMatchObject([
      { message: 'Use confirmDialog' },
    ]);
    expect(scanUiSourceViolations('web/src/Foo.tsx', `const props = { type: 'range' }; export const X = () => <input {...{ ...props }} />;`)).toMatchObject([
      { message: 'Use HsbSlider or HsbSliderField' },
    ]);
    expect(scanUiSourceViolations('web/src/Foo.tsx', `export const X = () => <input type="RANGE" />;`)).toMatchObject([
      { message: 'Use HsbSlider or HsbSliderField' },
    ]);
    expect(scanUiSourceViolations('web/src/Foo.tsx', `const obj = { createElement: (x: string) => x }; obj.createElement('select');`)).toHaveLength(0);
    expect(scanUiSourceViolations('web/src/Foo.tsx', `import * as R from 'react'; R.createElement('select');`)).toMatchObject([
      { message: 'Use AppSelect' },
    ]);
    expect(scanUiSourceViolations('web/src/Foo.tsx', `import React from 'react'; const R = React; R.createElement('select');`)).toMatchObject([
      { message: 'Use AppSelect' },
    ]);
    expect(scanUiSourceViolations('web/src/Foo.tsx', `import { default as R } from 'react'; R.createElement('select');`)).toMatchObject([
      { message: 'Use AppSelect' },
    ]);
    expect(scanUiSourceViolations('web/src/Foo.tsx', `const p = { type: 'range' }; export const X = () => <input {...{ ...p, type: 'text' }} />;`)).toHaveLength(0);
    expect(scanUiSourceViolations('web/src/Foo.tsx', `const k = 'confirm'; const { [k]: c } = window; c('hi');`)).toMatchObject([
      { message: 'Use confirmDialog' },
    ]);
    expect(scanUiSourceViolations('web/src/Foo.tsx', `window.window.alert('hi');`)).toMatchObject([
      { message: 'Use alertDialog' },
    ]);
    expect(scanUiSourceViolations('web/src/Foo.tsx', `const w = window.window; w.alert('hi');`)).toMatchObject([
      { message: 'Use alertDialog' },
    ]);
    expect(scanUiSourceViolations('web/src/Foo.tsx', `const p = { type: 'range' }; export const X = () => <input {...p} type="text" />;`)).toHaveLength(0);
    expect(scanUiSourceViolations('web/src/Foo.tsx', `const k = 'confirm'; let c: typeof window.confirm; ({ [k]: c } = window); c('hi');`)).toMatchObject([
      { message: 'Use confirmDialog' },
    ]);
  });

  it('PlayPauseMorphIcon 使用全浏览器通用顶点插值而非 CSS d: path(...)，支持平滑播放↔暂停变形', () => {
    const playFrame = playPauseMorphFrame(0);
    const midFrame = playPauseMorphFrame(0.5);
    const pauseFrame = playPauseMorphFrame(1);

    expect(playFrame.opacityB).toBe(0);
    expect(playFrame.dA).toContain('20.00');
    expect(midFrame.opacityB).toBeGreaterThan(0);
    expect(midFrame.opacityB).toBeLessThan(1);
    expect(midFrame.dA).not.toBe(playFrame.dA);
    expect(midFrame.dA).not.toBe(pauseFrame.dA);
    expect(pauseFrame.opacityB).toBe(1);
    expect(pauseFrame.dA).toBe('M 6.00 4.00 L 10.00 4.00 L 10.00 20.00 L 6.00 20.00 Z');
    expect(pauseFrame.dB).toBe('M 14.00 4.00 L 18.00 4.00 L 18.00 20.00 L 14.00 20.00 Z');

    const playHtml = renderToStaticMarkup(createElement(PlayPauseMorphIcon, { playing: false }));
    const pauseHtml = renderToStaticMarkup(createElement(PlayPauseMorphIcon, { playing: true }));
    expect(playHtml).toContain('opacity="0"');
    expect(pauseHtml).toContain('opacity="1"');
    expect(pauseHtml).toContain('is-playing');
    expect(sharedMotion).not.toMatch(/\.hsb-play-morph-[ab]\s*\{[\s\S]*?d:\s*path\(/);
  });

  it('SurfaceCard 支持 variant 与 padding 变体并保持默认输出向后兼容', () => {
    const defaultHtml = renderToStaticMarkup(createElement(SurfaceCard, null, 'plain'));
    const bentoHtml = renderToStaticMarkup(
      createElement(SurfaceCard, { variant: 'bento', padding: 'spacious', active: true }, 'bento'),
    );
    const glassNoMotionHtml = renderToStaticMarkup(
      createElement(SurfaceCard, { variant: 'glass', padding: 'compact', disableMotion: true }, 'glass'),
    );

    expect(defaultHtml).toContain('hsb-motion-card');
    expect(defaultHtml).toContain('data-hsb-card=""');
    expect(defaultHtml).not.toContain('data-surface-variant');
    expect(defaultHtml).not.toContain('hsb-surface-');

    expect(bentoHtml).toContain('data-surface-variant="bento"');
    expect(bentoHtml).toContain('hsb-surface-bento');
    expect(bentoHtml).toContain('hsb-surface-pad-spacious');
    expect(bentoHtml).toContain('is-active');

    expect(glassNoMotionHtml).toContain('data-surface-variant="glass"');
    expect(glassNoMotionHtml).toContain('hsb-surface-glass');
    expect(glassNoMotionHtml).toContain('hsb-surface-pad-compact');
    expect(glassNoMotionHtml).toContain('data-motion="none"');
    expect(glassNoMotionHtml).not.toContain('hsb-motion-card');
  });

  it('motion.css 定义 Apple 基础 Token、排版与图标工具类，并为玻璃表面提供降级与列表排除规则', () => {
    for (const token of [
      '--hsb-radius-bento',
      '--hsb-fill-1',
      '--hsb-shadow-apple-card',
      '--hsb-spring-snappy',
      '--hsb-ink-1',
      '--hsb-dur-hover-in',
      '--hsb-dur-hover-out',
    ]) {
      expect(sharedMotion).toContain(token);
    }

    for (const cls of ['.hsb-card-title', '.hsb-num', '.hsb-icon-active', '.hsb-surface-solid', '.hsb-surface-bento', '.hsb-surface-glass']) {
      expect(sharedMotion).toContain(cls);
    }

    const surfaceBaseRule = /:is\(\[data-surface-variant\]\):not\(([^)]*)\)\s*\{([^}]*)\}/.exec(sharedMotion);
    const surfaceHoverRule = /:is\(\[data-surface-variant\]\):not\(([^)]*)\):hover:not\(:where\(\.is-active,\s*\.is-expanded,\s*:focus-within\)\)\s*\{([^}]*)\}/.exec(sharedMotion);
    expect(surfaceBaseRule).not.toBeNull();
    expect(surfaceHoverRule).not.toBeNull();
    for (const excluded of [surfaceBaseRule![1], surfaceHoverRule![1]]) {
      expect(excluded).toContain("[data-motion='none'],");
      expect(excluded).toContain("[data-motion='none'] *");
      expect(excluded).toContain('.editor-view *');
      expect(excluded).toContain('.hsb-bml-list *');
    }

    const reducedTransparencyBlock = /@media\s*\(prefers-reduced-transparency:\s*reduce\)\s*\{([\s\S]*?)\n\}/.exec(sharedMotion);
    expect(reducedTransparencyBlock).not.toBeNull();
    expect(reducedTransparencyBlock![1]).toMatch(/\.hsb-surface-glass\s*\{[^}]*-webkit-backdrop-filter:\s*none\s*;[^}]*backdrop-filter:\s*none\s*;/);

    const perfGlassRule = /:root\[data-performance-mode='true'\]\s*\.hsb-surface-glass\s*\{([^}]*)\}/.exec(sharedMotion);
    expect(perfGlassRule).not.toBeNull();
    expect(perfGlassRule![1]).toMatch(/-webkit-backdrop-filter:\s*none\s*!important\s*;/);
    expect(perfGlassRule![1]).toMatch(/backdrop-filter:\s*none\s*!important\s*;/);

    const reducedMotionSurfaceRuleIdx = sharedMotion.lastIndexOf('@media (prefers-reduced-motion: reduce)');
    const surfaceBaseIdx = sharedMotion.indexOf(':is([data-surface-variant]):not(');
    expect(reducedMotionSurfaceRuleIdx).toBeGreaterThan(surfaceBaseIdx);
    const reducedMotionTail = sharedMotion.slice(reducedMotionSurfaceRuleIdx);
    expect(reducedMotionTail).toContain(":is([data-surface-variant]):not([data-motion='none'], [data-motion='none'] *, .editor-view *, .hsb-bml-list *):hover:not(:where(.is-active, .is-expanded, :focus-within))");
    expect(reducedMotionTail).toMatch(/transition:\s*none\s*;/);

    expect(sharedMotion).toMatch(/--hsb-ink-3:\s*#938cbe\s*;/);
  });
});

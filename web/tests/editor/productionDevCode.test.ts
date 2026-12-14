import path from 'node:path';
import { build } from 'esbuild';
import { beforeAll, describe, expect, it } from 'vitest';

const ROOT = path.resolve(__dirname, '../..');
const DEV_CONTENT = [
  '/tmp-phase9/',
  'MIMI - Slowly Night.osz',
  'fixture 导入失败',
  '演示节拍器 120 BPM',
  'local-audio-input',
  'dev.fixture-list',
  'dev.demo-track',
];

async function bundleEditor(dev: boolean): Promise<{ code: string; demoTrackBytes: number }> {
  const result = await build({
    absWorkingDir: ROOT,
    entryPoints: ['src/editor/EditorView.tsx'],
    bundle: true,
    write: false,
    platform: 'browser',
    format: 'esm',
    target: 'es2022',
    minify: true,
    charset: 'utf8',
    treeShaking: true,
    metafile: true,
    packages: 'external',
    // 此检查只扫描入口的开发代码隔离；URL 资源由正式 Vite 构建及产物扫描验证。
    external: ['*?worker&url'],
    plugins: [{ name: 'app-owned-editor-style', setup(plugin) {
      plugin.onResolve({ filter: /^\.\.\/NewcomerEventSection\.css$/ }, args =>
        args.importer.replaceAll('\\', '/').endsWith('/packages/shared/src/components/events/EventMarkdownEditor.tsx')
          ? { path: path.join(ROOT, 'src/components/NewcomerEventSection.css') } : undefined);
    } }],
    alias: { '@': path.join(ROOT, 'src') },
    loader: { '.css': 'empty', '.webp': 'empty' },
    define: { 'import.meta.env.DEV': String(dev) },
    logLevel: 'silent',
  });
  const demoTrackBytes = Object.values(result.metafile.outputs).reduce((total, output) => total +
    Object.entries(output.inputs).reduce((sum, [source, input]) =>
      sum + (source.endsWith('/audio/demoTrack.ts') ? input.bytesInOutput : 0), 0), 0);
  return { code: result.outputFiles[0].text, demoTrackBytes };
}

describe('实际编辑器入口的开发／生产编译隔离', () => {
  let production = '';
  let development = '';
  let productionDemoBytes = 0;
  let developmentDemoBytes = 0;

  beforeAll(async () => {
    const [prod, dev] = await Promise.all([bundleEditor(false), bundleEditor(true)]);
    production = prod.code;
    development = dev.code;
    productionDemoBytes = prod.demoTrackBytes;
    developmentDemoBytes = dev.demoTrackBytes;
  });

  it.each(DEV_CONTENT)('生产代码不包含开发专用内容：%s', (content) => {
    expect(production.includes(content), content).toBe(false);
  });

  it('生产没有音频诊断计数、复位数据或调试全局', () => {
    for (const content of ['contextsCreated', 'trackPlayersAlive', 'playToggleLastTs', '__osuAudioDebug', '__osuClockDebug', '[audioDebug]']) {
      expect(production.includes(content), content).toBe(false);
    }
  });

  it('开发构建保留测试导入、演示音轨、本地音频和诊断能力', () => {
    for (const content of [...DEV_CONTENT, 'contextsCreated', '__osuAudioDebug', '__osuClockDebug', '[audioDebug]']) {
      expect(development.includes(content), content).toBe(true);
    }
  });

  it('合成节拍器模块只在开发构建产生代码', () => {
    expect(productionDemoBytes).toBe(0);
    expect(developmentDemoBytes).toBeGreaterThan(0);
  });

  it('生产仍包含正式导入入口、中央定位条和引导演示', () => {
    for (const content of ['import-osu-input', 'import-osz-input', 'timeline-centre-marker', 'tutorial-cursor-demo', 'feature-menu']) {
      expect(production.includes(content), content).toBe(true);
    }
  });
});

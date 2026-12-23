import { resolveSharedBareDeps } from '../scripts/vite-shared-deps-plugin.mts';
import { defineConfig } from 'vitest/config';
import path from 'path';

// Vite 在加载配置时按 process.env.NODE_ENV 决定 import.meta.env.DEV；
// test.env 要等 worker 启动后才生效，所以必须在这里先固定为 test。
process.env.NODE_ENV = 'test';

export default defineConfig({
  // 测试始终运行在 test/dev 模式，不受外部 NODE_ENV=production 影响。
  mode: 'test',
  esbuild: { jsx: 'automatic' },
  plugins: [resolveSharedBareDeps(__dirname)],
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
      '@shared': path.resolve(__dirname, '../packages/shared/src'),
    },
  },
  test: {
    environment: 'node',
    include: ['tests/**/*.test.{ts,tsx}'],
    env: { NODE_ENV: 'test' },
  },
});

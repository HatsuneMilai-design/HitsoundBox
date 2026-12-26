import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const cloudDir = path.dirname(fileURLToPath(import.meta.url));
const webPkg = path.resolve(cloudDir, '../package.json');
const req = createRequire(webPkg);

const js = req('@eslint/js');
const globals = req('globals');
const tseslint = req('typescript-eslint');

export default tseslint.config(
  {
    ignores: ['dist-dev/**', 'dist-out/**', '.smoke/**', '.fixtures/**', 'node_modules/**', 'wasm/**'],
  },
  {
    files: ['src/**/*.ts'],
    extends: [js.configs.recommended, ...tseslint.configs.recommended],
    languageOptions: {
      ecmaVersion: 2022,
      globals: {
        ...globals.serviceworker,
      },
    },
    rules: {
      '@typescript-eslint/no-unused-vars': [
        'error',
        {
          argsIgnorePattern: '^_',
          varsIgnorePattern: '^_',
          caughtErrorsIgnorePattern: '^_',
        },
      ],
      '@typescript-eslint/no-explicit-any': 'error',
    },
  },
  {
    files: ['scripts/**/*.{js,mjs,cjs}'],
    extends: [js.configs.recommended],
    languageOptions: {
      ecmaVersion: 2022,
      globals: {
        ...globals.node,
      },
    },
    rules: {
      'no-unused-vars': [
        'error',
        {
          argsIgnorePattern: '^_',
          varsIgnorePattern: '^_',
          caughtErrorsIgnorePattern: '^_',
        },
      ],
    },
  },
  {
    // Vendored SheetJS bz2 1.0.1 decoder keeps @ts-nocheck with explicit growth-boundary guards.
    files: ['src/boundedBzip2.ts'],
    rules: {
      '@typescript-eslint/ban-ts-comment': 'off',
    },
  },
);

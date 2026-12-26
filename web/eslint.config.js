import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import js from '@eslint/js'
import globals from 'globals'
import reactHooks from 'eslint-plugin-react-hooks'
import reactRefresh from 'eslint-plugin-react-refresh'
import tseslint from 'typescript-eslint'
import { defineConfig, globalIgnores } from 'eslint/config'

const sharedRoot = fileURLToPath(new URL('../packages/shared/src', import.meta.url))
const shimPaths = readdirSync(sharedRoot, { recursive: true, withFileTypes: true })
  .filter(entry => entry.isFile() && entry.name.endsWith('.tsx'))
  .map(entry => 'src/' + path.relative(sharedRoot, path.join(entry.parentPath, entry.name)).split(path.sep).join('/'))
  .filter(file => readFileSync(new URL(file, import.meta.url), 'utf8').trim().split(/\r?\n/).every(line =>
    /^export (?:\*|\{ default \}) from ['"][^'"]*packages\/shared\/src\/[^'"]+['"];?$/.test(line.trim())))

export default defineConfig([
  globalIgnores(['dist', 'cloud/.smoke', 'cloud/dist-dev', 'cloud/dist-out', 'data', 'ui-audit']),
  {
    files: ['**/*.{ts,tsx}'],
    extends: [
      js.configs.recommended,
      tseslint.configs.recommended,
      reactHooks.configs.flat.recommended,
      reactRefresh.configs.vite,
    ],
    languageOptions: {
      ecmaVersion: 2020,
      globals: globals.browser,
    },
    rules: {
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
    },
  },
  {
    files: ['scripts/**/*.{js,mjs}'],
    extends: [js.configs.recommended],
    languageOptions: {
      ecmaVersion: 2022,
      globals: globals.node,
    },
    rules: {
      'no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrorsIgnorePattern: '^_' }],
    },
  },
  { files: shimPaths, rules: { 'react-refresh/only-export-components': 'off' } },
])

import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = fileURLToPath(new URL('../', import.meta.url));
const appDir = ['web', 'desktop'].find((app) =>
  existsSync(path.join(repoRoot, app, 'node_modules', 'eslint', 'package.json')),
);
if (!appDir) {
  throw new Error('ESLint is missing. Run npm ci --prefix web or npm ci --prefix desktop.');
}
const req = createRequire(import.meta.url);
const { ESLint } = req(path.join(repoRoot, appDir, 'node_modules', 'eslint'));

const eslint = new ESLint({
  cwd: repoRoot,
  overrideConfigFile: path.join(repoRoot, appDir, 'eslint.config.js'),
});

const results = await eslint.lintFiles(['scripts/**/*.{js,mjs}']);
if (results.length === 0) {
  throw new Error('No root scripts matched ESLint configuration.');
}
const formatter = await eslint.loadFormatter('stylish');
const output = formatter.format(results);
const errorCount = results.reduce((sum, res) => sum + res.errorCount, 0);
const warningCount = results.reduce((sum, res) => sum + res.warningCount, 0);
if (output) {
  console.error(output);
}
if (errorCount > 0) {
  process.exit(1);
}
console.log(`Linted ${results.length} root scripts (${warningCount} warnings, 0 errors).`);

import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const pyScript = path.join(__dirname, 'generate-combo-numerals.py');

const res = spawnSync('python', [pyScript], { stdio: 'inherit' });
if (res.error) {
  console.error('Failed to invoke python for generate-combo-numerals.py:', res.error.message);
  process.exit(1);
}
process.exit(res.status ?? 0);

import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// On Windows a packaged terminal can give Node a Temp directory that the native
// workerd child cannot write. Miniflare uses os.tmpdir() for a random directory
// per instance, including its cache objects, even when resourceTmpPath is set.
// In deep git worktree paths, keep the Miniflare temp root short so D1 SQLite
// paths (<tmp>/miniflare-<id>/d1/miniflare-D1DatabaseObject/<sha>.sqlite-wal)
// stay below Windows MAX_PATH (260 chars).
if (process.platform === 'win32') {
  const defaultTmp = fileURLToPath(new URL('../.smoke/native-tmp/', import.meta.url));
  const shortBase = process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'hsb-smoke-tmp') : '';
  const tmp = defaultTmp.length > 90 && shortBase && shortBase.length < defaultTmp.length ? shortBase : defaultTmp;
  mkdirSync(tmp, { recursive: true });
  process.env.TEMP = tmp;
  process.env.TMP = tmp;
}

import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// On Windows a packaged terminal can give Node a Temp directory that the native
// workerd child cannot write. Miniflare uses os.tmpdir() for a random directory
// per instance, including its cache objects, even when resourceTmpPath is set.
if (process.platform === 'win32') {
  const tmp = fileURLToPath(new URL('../.smoke/native-tmp/', import.meta.url));
  mkdirSync(tmp, { recursive: true });
  process.env.TEMP = tmp;
  process.env.TMP = tmp;
}

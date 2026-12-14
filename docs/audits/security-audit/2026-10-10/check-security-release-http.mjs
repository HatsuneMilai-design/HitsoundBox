import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';

const run = promisify(execFile);
const origin = 'https://osu-sound-library.ppysb.workers.dev';
const reportPath = 'security-audit/2026-10-10/production-security-release-checks.json';
const phase = process.argv[2] || 'before';
const workerVersion = process.argv[3] || null;
const report = existsSync(reportPath) ? JSON.parse(readFileSync(reportPath, 'utf8')) : {};

async function request(path, head = false) {
  try {
    const args = ['--proxy', 'http://127.0.0.1:7892', '--silent', '--show-error', '--max-time', '20', '--include'];
    if (head) args.push('--head');
    args.push(origin + path);
    const { stdout } = await run('curl.exe', args, { encoding: 'utf8', maxBuffer: 4 * 1024 * 1024 });
    let remaining = stdout, status = null, headers = {};
    while (remaining.startsWith('HTTP/')) {
      const separator = remaining.includes('\r\n\r\n') ? '\r\n\r\n' : '\n\n';
      const end = remaining.indexOf(separator);
      if (end < 0) throw new Error('Incomplete HTTP headers');
      const lines = remaining.slice(0, end).split(/\r?\n/);
      status = Number(lines[0].split(' ')[1]);
      headers = {};
      for (const line of lines.slice(1)) {
        const colon = line.indexOf(':');
        if (colon > 0) headers[line.slice(0, colon).toLowerCase()] = line.slice(colon + 1).trim();
      }
      remaining = remaining.slice(end + separator.length);
    }
    return {
      path, method: head ? 'HEAD' : 'GET', status,
      contentType: headers['content-type'] || null,
      contentLength: headers['content-length'] || null,
      csp: headers['content-security-policy'] || null,
      nosniff: headers['x-content-type-options'] || null,
      cacheControl: headers['cache-control'] || null,
      etag: headers.etag || null,
      body: remaining,
    };
  } catch (error) {
    return { path, method: head ? 'HEAD' : 'GET', error: String(error.message).split('\n')[0] };
  }
}

const routes = ['/api/health', '/api/libraries', '/api/settings', '/', '/static', '/editor', '/admin/users'];
const raw = await Promise.all(routes.map(path => request(path)));
const checks = raw.map(({ body, ...row }) => {
  if (typeof body !== 'string') return row;
  if (row.contentType?.includes('json')) {
    try {
      const json = JSON.parse(body);
      if (row.path === '/api/health') row.health = json;
      if (row.path === '/api/libraries') row.libraries = (json.libraries || []).map(l => ({
        id: l.id, name: l.library_name, owner: l.owner_username || l.username || null,
        isSystem: l.is_system, count: l.file_count,
      }));
      if (row.path === '/api/settings') row.publicSettings = json;
    } catch { row.invalidJson = true; }
  } else if (row.contentType?.includes('html')) {
    row.htmlSha256 = createHash('sha256').update(body).digest('hex');
    row.scripts = [...body.matchAll(/<script\b[^>]*\bsrc=["']([^"']+)["']/gi)].map(m => m[1]);
    row.preloadAssets = [...body.matchAll(/<link\b[^>]*\bhref=["']([^"']+\.js)["']/gi)].map(m => m[1]);
  }
  return row;
});
const assetPaths = [...new Set(checks.flatMap(c => [...(c.scripts || []), ...(c.preloadAssets || [])]))]
  .filter(path => path.startsWith('/assets/'));
const assets = (await Promise.all(assetPaths.map(path => request(path, true)))).map(({ body, ...row }) => row);

if (phase === 'before') {
  const detail = await request('/api/libraries/1');
  if (detail.body) {
    try {
      const json = JSON.parse(detail.body);
      const ordinary = json.files?.find(f => f.path && !f.path.startsWith('__'));
      if (ordinary) report.ordinaryAudioPath = '/community/1/' + ordinary.path.split('/').map(encodeURIComponent).join('/');
    } catch { /* sample selection omitted on invalid JSON */ }
  }
}
const audio = phase === 'after' ? (await Promise.all([
  '/samples/official/v2/normal/hitnormal.wav', report.ordinaryAudioPath,
].filter(Boolean).map(path => request(path, true)))).map(({ body, ...row }) => row) : [];

report[phase] = { checkedAt: new Date().toISOString(), workerVersionProvidedByDeployer: workerVersion, checks, assets, audio };
writeFileSync(reportPath, JSON.stringify(report, null, 2) + '\n', 'utf8');
console.log(JSON.stringify({ phase, checks: checks.map(c => ({ path: c.path, status: c.status, error: c.error, health: c.health, libraries: c.libraries, scripts: c.scripts })), assets: assets.map(a => ({ path: a.path, status: a.status, contentType: a.contentType })), ordinaryAudioPath: report.ordinaryAudioPath, audio }, null, 2));

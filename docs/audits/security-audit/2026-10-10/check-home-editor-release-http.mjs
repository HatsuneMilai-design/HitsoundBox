import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';

const run = promisify(execFile);
const origin = 'https://osu-sound-library.ppysb.workers.dev';
const reportPath = 'security-audit/2026-10-10/production-home-editor-release.json';
const phase = process.argv[2] || 'before';
if (!['before', 'after'].includes(phase)) throw new Error('Expected before or after');
const report = existsSync(reportPath) ? JSON.parse(readFileSync(reportPath, 'utf8')) : {};
const expectedAssets = readdirSync('dist/assets').filter(name => /^(index-.*\.(js|css)|EditorView-.*\.js)$/.test(name));

async function request(path, head = false) {
  const args = ['--proxy', 'http://127.0.0.1:7892', '--silent', '--show-error', '--max-time', '25', '--include'];
  if (head) args.push('--head');
  args.push(origin + path);
  try {
    const { stdout } = await run('curl.exe', args, { encoding: 'utf8', maxBuffer: 2 * 1024 * 1024 });
    let body = stdout, status, headers;
    while (body.startsWith('HTTP/')) {
      const end = body.indexOf('\r\n\r\n');
      if (end < 0) throw new Error('Incomplete headers');
      const lines = body.slice(0, end).split('\r\n');
      status = Number(lines[0].split(' ')[1]);
      headers = Object.fromEntries(lines.slice(1).flatMap(line => {
        const colon = line.indexOf(':');
        return colon > 0 ? [[line.slice(0, colon).toLowerCase(), line.slice(colon + 1).trim()]] : [];
      }));
      body = body.slice(end + 4);
    }
    const row = { path, method: head ? 'HEAD' : 'GET', status };
    for (const key of ['content-type', 'content-length', 'content-security-policy', 'x-content-type-options', 'cache-control', 'etag']) {
      if (headers[key]) row[key] = headers[key];
    }
    if (!head && headers['content-type']?.includes('html')) {
      row.htmlSha256 = createHash('sha256').update(body).digest('hex');
      row.scripts = [...body.matchAll(/<script\b[^>]*\bsrc=["']([^"']+)["']/gi)].map(m => m[1]);
      row.styles = [...body.matchAll(/<link\b[^>]*\bhref=["']([^"']+\.css)["']/gi)].map(m => m[1]);
    }
    if (!head && headers['content-type']?.includes('json')) {
      const data = JSON.parse(body);
      if (path === '/api/health') row.health = data;
      if (path === '/api/libraries') row.libraries = data.libraries?.map(l => ({ id: l.id, name: l.library_name, system: l.is_system, count: l.file_count }));
      if (path === '/api/recommendations') row.recommendations = data.recommendations?.map(r => ({ id: r.id, beatmapsetId: r.beatmapset_id, title: r.title }));
    }
    return row;
  } catch (error) {
    return { path, method: head ? 'HEAD' : 'GET', error: String(error.message).split('\n')[0] };
  }
}

const routes = ['/', '/editor', '/community', '/admin/users', '/api/health', '/api/libraries', '/api/recommendations', '/api/libraries/popular', '/api/auth/mock'];
const checks = await Promise.all(routes.map(path => request(path)));
const index = checks.find(c => c.path === '/');
const assets = phase === 'after'
  ? expectedAssets.map(name => '/assets/' + name)
  : [...new Set(checks.flatMap(c => [...(c.scripts || []), ...(c.styles || [])]))];
checks.push(...await Promise.all(assets.map(path => request(path, true))));
checks.push(...await Promise.all([
  '/samples/official/v2/normal/hitnormal.wav',
  '/community/1/hitsounding_starter_pack/all%20purpose%20clap.wav',
].map(path => request(path, true))));
const failures = checks.filter(c => c.error || c.status !== (
  c.path === '/api/auth/mock' || (phase === 'after' && c.path === '/api/libraries/popular') ? 404 : 200
));
for (const check of checks) {
  if (check.path.startsWith('/assets/') && !(
    check.path.endsWith('.js') ? /javascript/.test(check['content-type']) : /text\/css/.test(check['content-type'])
  )) failures.push({ path: check.path, error: 'Unexpected asset MIME type' });
  if (check.path.endsWith('.wav') && !/^audio\//.test(check['content-type'])) failures.push({ path: check.path, error: 'Unexpected audio MIME type' });
  if (check.status === 200 && check['x-content-type-options'] !== 'nosniff') failures.push({ path: check.path, error: 'Missing nosniff header' });
}
if (checks.find(c => c.path === '/api/health')?.health?.ok !== true) failures.push({ error: 'Health check failed' });
if (phase === 'after') {
  const expectedJs = expectedAssets.find(name => /^index-.*\.js$/.test(name));
  if (!index.scripts?.includes('/assets/' + expectedJs)) failures.push({ error: 'Unexpected production index asset' });
  if (!index['content-security-policy']?.includes('https://api.sayobot.cn https://txy1.sayobot.cn https://cmcc.sayobot.cn:25225')) failures.push({ error: 'Missing exact mirror CSP origins' });
}
report[phase] = { checkedAt: new Date().toISOString(), releaseCommit: '9b1a275', workerVersionProvidedByDeployer: process.argv[3] || null, expectedAssets, checks, failures };
writeFileSync(reportPath, JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify({ phase, failures, checks: checks.map(c => ({ path: c.path, status: c.status, error: c.error, health: c.health, libraries: c.libraries, recommendations: c.recommendations, scripts: c.scripts })) }, null, 2));
if (failures.length) process.exitCode = 1;

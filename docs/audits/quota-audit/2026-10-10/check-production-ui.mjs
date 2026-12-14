// 只读发布核验：不请求下载、备份、上传或统计写入接口。
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';

const run = promisify(execFile);
const origin = 'https://osu-sound-library.ppysb.workers.dev';
async function request(path, head = false) {
  const args = ['--proxy', 'http://127.0.0.1:7892', '--silent', '--show-error', '--max-time', '20', '--include'];
  if (head) args.push('--head');
  args.push(origin + path);
  const { stdout } = await run('curl.exe', args, { encoding: 'utf8', maxBuffer: 1024 * 1024 });
  let body = stdout, status, headers;
  while (body.startsWith('HTTP/')) {
    const separator = body.includes('\r\n\r\n') ? '\r\n\r\n' : '\n\n';
    const end = body.indexOf(separator);
    if (end < 0) throw new Error('Incomplete HTTP headers');
    const lines = body.slice(0, end).split(/\r?\n/);
    status = Number(lines.shift().split(' ')[1]);
    headers = Object.fromEntries(lines.filter(line => line.includes(':')).map(line => {
      const colon = line.indexOf(':');
      return [line.slice(0, colon).toLowerCase(), line.slice(colon + 1).trim()];
    }));
    body = body.slice(end + separator.length);
  }
  const row = { path, method: head ? 'HEAD' : 'GET', status, contentType: headers['content-type'],
    csp: headers['content-security-policy'], nosniff: headers['x-content-type-options'] };
  if (path === '/api/health') row.health = JSON.parse(body);
  if (row.contentType?.includes('html')) {
    row.htmlSha256 = createHash('sha256').update(body).digest('hex');
    row.scripts = [...body.matchAll(/<script\b[^>]*\bsrc=["']([^"']+)["']/gi)].map(m => m[1]);
    row.preloads = [...body.matchAll(/<link\b[^>]*\bhref=["']([^"']+\.js)["']/gi)].map(m => m[1]);
  }
  return row;
}

const checks = await Promise.all(['/api/health', '/', '/editor'].map(path => request(path)));
const assetPaths = [...new Set(checks.flatMap(row => [...(row.scripts || []), ...(row.preloads || [])]))];
const assets = await Promise.all(assetPaths.map(path => request(path, true)));
const report = { checkedAt: new Date().toISOString(), workerVersionProvidedByDeployer: process.argv[2] || null,
  checks, assets, note: '仅保存公开页面与白名单响应字段，不携带登录凭据。HTTP不返回Worker版本ID。' };
writeFileSync('quota-audit/2026-10-10/production-ui-http.json', JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify({ checks: checks.map(row => ({ path: row.path, status: row.status, scripts: row.scripts, health: row.health })),
  assets: assets.map(row => ({ path: row.path, status: row.status, contentType: row.contentType })) }, null, 2));
if ([...checks, ...assets].some(row => row.status !== 200) || !checks[0].health?.ok) process.exitCode = 1;

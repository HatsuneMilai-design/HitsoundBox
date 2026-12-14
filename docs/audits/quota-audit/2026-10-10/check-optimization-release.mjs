// 只读发布核验：公开页面、静态资源和无正文 HEAD，不生成下载包或备份。
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';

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
    contentLength: headers['content-length'], cacheControl: headers['cache-control'],
    attachment: headers['content-disposition'], bodyBytes: Buffer.byteLength(body),
    csp: headers['content-security-policy'], nosniff: headers['x-content-type-options'] };
  if (path === '/api/health') row.health = JSON.parse(body);
  if (path === '/api/libraries') row.libraries = JSON.parse(body).libraries.map(l => ({ id: l.id, name: l.library_name, files: l.file_count, system: l.is_system }));
  if (row.contentType?.includes('html') && !head) {
    row.htmlSha256 = createHash('sha256').update(body).digest('hex');
    row.scripts = [...body.matchAll(/<script\b[^>]*\bsrc=["']([^"']+)["']/gi)].map(m => m[1]);
    row.preloads = [...body.matchAll(/<link\b[^>]*\bhref=["']([^"']+\.js)["']/gi)].map(m => m[1]);
  }
  return row;
}

const checks = await Promise.all(['/api/health', '/api/libraries', '/', '/editor'].map(path => request(path)));
const heads = await Promise.all([
  '/api/search?q=hitnormal&scope=files', '/api/libraries/1/download.zip',
  '/api/libraries/1/file/download?path=hitsounding_starter_pack%2Fall%20purpose%20clap.wav',
].map(path => request(path, true)));
const assetPaths = [...new Set(checks.flatMap(row => [...(row.scripts || []), ...(row.preloads || [])]))];
const assets = await Promise.all(assetPaths.map(path => request(path, true)));
const expectedMain = [...readFileSync('dist/index.html', 'utf8').matchAll(/<script\b[^>]*\bsrc=["']([^"']+)["']/gi)].map(m => m[1]);
const currentFrontend = checks.filter(row => row.scripts).every(row => JSON.stringify(row.scripts) === JSON.stringify(expectedMain));
const report = { checkedAt: new Date().toISOString(), workerVersionProvidedByDeployer: process.argv[2] || null,
  expectedMain, currentFrontend, checks, heads, assets,
  note: '无登录凭据，仅公开响应白名单。HEAD无统计写入和ZIP生成由隔离测试核实；HTTP本身不返回Worker版本ID。' };
writeFileSync('quota-audit/2026-10-10/production-optimization-http.json', JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify({ currentFrontend, checks: checks.map(row => ({ path: row.path, status: row.status, scripts: row.scripts, health: row.health, libraries: row.libraries })),
  heads: heads.map(row => ({ path: row.path, status: row.status, type: row.contentType, bodyBytes: row.bodyBytes })),
  assets: assets.map(row => ({ path: row.path, status: row.status, contentType: row.contentType })) }, null, 2));
if ([...checks, ...heads, ...assets].some(row => row.status !== 200) || !checks[0].health?.ok || !currentFrontend || heads.some(row => row.bodyBytes)) process.exitCode = 1;

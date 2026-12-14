/** Loopback-only remote-preview bridge. Preview/control credentials stay in memory. */
import fs from 'node:fs/promises';
import path from 'node:path';
import http from 'node:http';
import { timingSafeEqual } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const args = new Map();
for (let i = 2; i < process.argv.length; i++) {
  const item = process.argv[i];
  if (!item.startsWith('--')) continue;
  args.set(item.slice(2), process.argv[i + 1]?.startsWith('--') || !process.argv[i + 1] ? true : process.argv[++i]);
}
if (typeof args.get('control') !== 'string') throw new Error('A private control configuration path is required');
const controlFile = path.resolve(args.get('control'));
const control = JSON.parse(await fs.readFile(controlFile, 'utf8'));
const variables = await fs.readFile(control.secretsFile, 'utf8');
const key = /^SOUND_CONTROL_KEY=(.+)$/m.exec(variables)?.[1]?.trim();
const expires = Number(/^SOUND_CONTROL_EXPIRES=(.+)$/m.exec(variables)?.[1]?.trim());
if (!key || key.length < 64 || !Number.isFinite(expires) || expires <= Date.now()) throw new Error('Private maintenance credentials are missing or expired');
const port = Number(args.get('port') ?? 8793);
if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('Invalid loopback port');
const cloud = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const proxyUrl = 'http://127.0.0.1:7892';
process.env.HTTP_PROXY = proxyUrl;
process.env.HTTPS_PROXY = proxyUrl;
process.env.NO_PROXY = '127.0.0.1,localhost,::1';
process.env.WRANGLER_LOG = 'none';
process.env.WRANGLER_SEND_METRICS = 'false';
const require = createRequire(path.join(cloud, 'package.json'));
const { unstable_DevEnv } = require('wrangler');
const { fetch, ProxyAgent } = require('undici');
const dispatcher = new ProxyAgent(proxyUrl);
const dev = new unstable_DevEnv();
let worker, server, proxyData, closed = false;
let resolvePreview, rejectPreview;
const previewReady = new Promise((resolve, reject) => { resolvePreview = resolve; rejectPreview = reject; });
const validatePreview = data => {
  const url = new URL('https://invalid.invalid');
  Object.assign(url, data?.userWorkerUrl ?? {});
  if (url.protocol !== 'https:' || url.port && url.port !== '443' || !url.hostname.endsWith('.workers.dev') || url.username || url.password) throw new Error('Remote preview host failed the Cloudflare allowlist');
  if (typeof data?.headers?.['cf-workers-preview-token'] !== 'string' || !data.headers['cf-workers-preview-token']) throw new Error('Remote preview credential is unavailable');
  return url;
};
dev.on('reloadComplete', event => {
  try { validatePreview(event.proxyData); proxyData = event.proxyData; resolvePreview(); }
  catch { rejectPreview(new Error('Remote preview initialization returned invalid routing metadata')); }
});
dev.on('error', event => { if (!proxyData) rejectPreview(new Error(`Remote preview initialization failed in ${event.source ?? 'controller'}`)); });

async function remote(method, route, headers, body) {
  if (!proxyData) throw new Error('Remote preview is not ready');
  if (!(method === 'GET' && route === '/status' || method === 'POST' && route === '/run')) throw new Error('Unsupported maintenance route');
  const url = validatePreview(proxyData);
  url.pathname = route;
  const output = new Headers(headers);
  output.delete('host'); output.delete('connection'); output.delete('proxy-authorization');
  for (const [name, value] of Object.entries(proxyData.headers ?? {})) if (value !== undefined) output.set(name, value);
  output.set('MF-Original-URL', `http://127.0.0.1:${port}${route}`);
  return fetch(url, { method, headers: output, ...(body ? { body } : {}), dispatcher, redirect: 'manual', signal: AbortSignal.timeout(90_000) });
}
function authorized(value) {
  return Date.now() <= expires && typeof value === 'string' && value.length === key.length
    && timingSafeEqual(Buffer.from(value), Buffer.from(key));
}
async function dispose() {
  if (closed) return;
  closed = true;
  if (server) await new Promise(resolve => server.close(resolve));
  if (worker) await worker.dispose(); else await dev.teardown();
  await dispatcher.close();
}

try {
  worker = await dev.startWorker({
    config: path.join(cloud, 'wrangler.sound-maintenance.toml'), envFiles: [control.secretsFile],
    dev: { remote: true, inspector: false, watch: false, logLevel: 'none',
      server: { hostname: '127.0.0.1', port: 0 }, persist: false },
  });
  const startupTimer = setTimeout(() => rejectPreview(new Error('Remote preview initialization timed out')), 60_000);
  try { await previewReady; } finally { clearTimeout(startupTimer); }
  // This reaches the actual preview worker without its app-level key. Its 404
  // returns before any DB schema/status/action code and performs no data writes.
  const probe = await remote('GET', '/status', {}, undefined);
  const probeStatus = probe.status;
  await probe.body?.cancel();
  if (probeStatus !== 404) throw new Error(`Unauthorized remote-preview probe returned HTTP ${probeStatus}`);
  server = http.createServer(async (request, response) => {
    const route = new URL(request.url, `http://127.0.0.1:${port}`).pathname;
    const origin = request.headers.origin;
    if (!authorized(request.headers['x-sound-control-key']) || origin && origin !== `http://127.0.0.1:${port}`
      || !(request.method === 'GET' && route === '/status' || request.method === 'POST' && route === '/run')) {
      response.writeHead(404, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      response.end('{"error":"not found"}'); return;
    }
    try {
      const chunks = []; let size = 0;
      for await (const chunk of request) { size += chunk.length; if (size > 4096) throw new Error('Request body exceeds maintenance limit'); chunks.push(chunk); }
      const upstream = await remote(request.method, route, request.headers, chunks.length ? Buffer.concat(chunks) : undefined);
      const body = Buffer.from(await upstream.arrayBuffer());
      response.writeHead(upstream.status, { 'Content-Type': upstream.headers.get('Content-Type') ?? 'application/json', 'Cache-Control': 'no-store' });
      response.end(body);
    } catch {
      response.writeHead(502, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      response.end('{"error":"remote maintenance transport failed"}');
    }
  });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(port, '127.0.0.1', resolve); });
  const bridgeControl = path.resolve(args.get('output') ?? path.join(path.dirname(controlFile), 'private-bridge-control-path.json'));
  await fs.writeFile(bridgeControl, JSON.stringify({ ...control, base: `http://127.0.0.1:${port}` }, null, 2) + '\n');
  console.log(JSON.stringify({ ready: true, base: `http://127.0.0.1:${port}`, control: bridgeControl, remoteUnauthorizedStatus: probeStatus,
    credentialsPrinted: false, dataActionsInvoked: false }));
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, async () => { await dispose(); process.exit(0); });
} catch (error) {
  console.error(JSON.stringify({ ready: false, error: error.message, causeCode: error.cause?.code, credentialsPrinted: false, dataActionsInvoked: false }));
  await dispose(); process.exitCode = 1;
}

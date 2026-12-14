/**
 * osu-exchange-relay.mjs — osu! OAuth code 交换中继（零依赖，Node >= 18 直接运行）。
 *
 * 为什么存在：Cloudflare Workers 的出口 IP 段会被 osu! 前面的 Cloudflare 按 IP
 * 限流（429 / error 1015），共享额度被同机房其他站点耗尽后长期不恢复。
 * 本中继运行在非 Cloudflare 网络（你的电脑 / 任意 VPS / Vercel / Deno Deploy），
 * 替 Worker 完成 code → token → /me，返回归一化用户资料。
 *
 * 环境变量：
 *   OSU_CLIENT_ID      osu! OAuth 应用 ID
 *   OSU_CLIENT_SECRET  osu! OAuth 应用密钥
 *   OSU_REDIRECT_URI   必须与 osu! 应用后台登记的回调地址完全一致
 *   RELAY_KEY          共享密钥，Worker 请求时带 X-Relay-Key 头校验
 *   PORT               监听端口（默认 8788）
 *
 * 端点：
 *   GET  /health   → { ok: true }（探活，不校验密钥）
 *   POST /exchange → 头 X-Relay-Key，体 { "code": "..." }
 *                    成功 { ok: true, profile }；失败 { ok: false, status }
 */
import http from 'node:http';
import { createHash, timingSafeEqual } from 'node:crypto';

const HOST = process.env.HOST || '127.0.0.1';
const PORT = Number(process.env.PORT || 8788);
const CLIENT_ID = process.env.OSU_CLIENT_ID || '';
const CLIENT_SECRET = process.env.OSU_CLIENT_SECRET || '';
const REDIRECT_URI = process.env.OSU_REDIRECT_URI || '';
const RELAY_KEY = process.env.RELAY_KEY || '';

const UA = 'osu-sound-library-relay/1.0';
/** 请求体上限（{ code } 只有几百字节；2026-10-08 安全自检：防无界读取）。 */
const MAX_BODY = 4096;

/** 常数时间比较中继密钥（先各自 SHA-256 定长，避免长度与逐字节时序泄露）。 */
function keyMatches(given) {
  if (!RELAY_KEY || typeof given !== 'string') return false;
  const a = createHash('sha256').update(given).digest();
  const b = createHash('sha256').update(RELAY_KEY).digest();
  return timingSafeEqual(a, b);
}

const send = (res, status, obj) => {
  const body = JSON.stringify(obj);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(body);
};

async function exchange(code) {
  const tokenRes = await fetch('https://osu.ppy.sh/oauth/token', {
    method: 'POST',
    signal: AbortSignal.timeout(15_000),
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      Accept: 'application/json',
      'User-Agent': UA,
    },
    body: new URLSearchParams({
      client_id: CLIENT_ID,
      client_secret: CLIENT_SECRET,
      code,
      grant_type: 'authorization_code',
      redirect_uri: REDIRECT_URI,
    }).toString(),
  });
  if (!tokenRes.ok) return { ok: false, status: tokenRes.status };
  const token = await tokenRes.json();
  if (!token.access_token) return { ok: false, status: 502 };

  const meRes = await fetch('https://osu.ppy.sh/api/v2/me', {
    signal: AbortSignal.timeout(15_000),
    headers: { Authorization: `Bearer ${token.access_token}`, Accept: 'application/json', 'User-Agent': UA },
  });
  if (!meRes.ok) return { ok: false, status: meRes.status };
  const me = await meRes.json();
  if (!me.id) return { ok: false, status: 502 };

  return {
    ok: true,
    profile: {
      osu_id: me.id,
      username: me.username ?? '',
      avatar: me.avatar_url ?? '',
      profile_url: `https://osu.ppy.sh/users/${me.id}`,
      country: me.country?.code ?? '',
      pp: me.statistics?.pp ?? null,
      accuracy: me.statistics?.accuracy ?? null,
      rank: me.statistics?.global_rank ?? null,
    },
  };
}

const server = http.createServer(async (req, res) => {
  try {
    if (req.method === 'GET' && req.url === '/health') return send(res, 200, { ok: true });
    if (req.method !== 'POST' || req.url !== '/exchange') return send(res, 404, { error: 'not found' });
    if (!keyMatches(req.headers['x-relay-key'])) {
      return send(res, 401, { ok: false, status: 401, error: 'bad relay key' });
    }
    let raw = '';
    for await (const chunk of req) {
      raw += chunk;
      if (raw.length > MAX_BODY) return send(res, 413, { ok: false, status: 413, error: 'body too large' });
    }
    const code = JSON.parse(raw || '{}').code;
    if (typeof code !== 'string' || !code) return send(res, 400, { ok: false, status: 400, error: 'missing code' });
    const result = await exchange(code);
    send(res, 200, result);
  } catch (err) {
    send(res, 502, { ok: false, status: 502, error: String(err?.message ?? err) });
  }
});

server.listen(PORT, HOST, () => {
  console.log(`[relay]  osu! 登录中继已启动: http://${HOST}:${PORT}`);
  console.log(`[relay]  client_id=${CLIENT_ID}  redirect_uri=${REDIRECT_URI}`);
  if (!CLIENT_ID || !CLIENT_SECRET || !RELAY_KEY) {
    console.warn('[relay]  警告：OSU_CLIENT_ID / OSU_CLIENT_SECRET / RELAY_KEY 未配齐！');
  }
});

/**
 * api/exchange.js — osu! OAuth code 交换中继（Vercel Serverless Function）。
 * 与 cloud/relay/osu-exchange-relay.mjs 逻辑一致：Worker 发来 { code }，
 * 本函数完成 code → token → /me，返回归一化 profile。
 * 安全：X-Relay-Key 头必须等于 RELAY_KEY 环境变量。
 *
 * 环境变量（vercel env add）：
 *   OSU_CLIENT_ID / OSU_CLIENT_SECRET / OSU_REDIRECT_URI / RELAY_KEY
 */
import { createHash, timingSafeEqual } from 'node:crypto';

const UA = 'osu-sound-library-relay/1.0';

/** 常数时间比较中继密钥（2026-10-08 安全自检；先 SHA-256 定长）。 */
function keyMatches(given) {
  const expected = process.env.RELAY_KEY;
  if (!expected || typeof given !== 'string') return false;
  const a = createHash('sha256').update(given).digest();
  const b = createHash('sha256').update(expected).digest();
  return timingSafeEqual(a, b);
}

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(404).json({ error: 'not found' });
  if (!keyMatches(req.headers['x-relay-key'])) {
    return res.status(401).json({ ok: false, status: 401 });
  }
  const code = req.body?.code;
  if (typeof code !== 'string' || !code) return res.status(400).json({ ok: false, status: 400 });

  try {
    const tokenRes = await fetch('https://osu.ppy.sh/oauth/token', {
      method: 'POST',
      signal: AbortSignal.timeout(15_000),
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json',
        'User-Agent': UA,
      },
      body: new URLSearchParams({
        client_id: process.env.OSU_CLIENT_ID ?? '',
        client_secret: process.env.OSU_CLIENT_SECRET ?? '',
        code,
        grant_type: 'authorization_code',
        redirect_uri: process.env.OSU_REDIRECT_URI ?? '',
      }).toString(),
    });
    if (!tokenRes.ok) return res.status(200).json({ ok: false, status: tokenRes.status });
    const token = await tokenRes.json();
    if (!token.access_token) return res.status(200).json({ ok: false, status: 502 });

    const meRes = await fetch('https://osu.ppy.sh/api/v2/me', {
      signal: AbortSignal.timeout(15_000),
      headers: {
        Authorization: `Bearer ${token.access_token}`,
        Accept: 'application/json',
        'User-Agent': UA,
      },
    });
    if (!meRes.ok) return res.status(200).json({ ok: false, status: meRes.status });
    const me = await meRes.json();
    if (!me.id) return res.status(200).json({ ok: false, status: 502 });

    return res.status(200).json({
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
    });
  } catch (err) {
    return res.status(200).json({ ok: false, status: 502, error: String(err?.message ?? err) });
  }
}

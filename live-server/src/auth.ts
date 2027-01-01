import crypto from 'node:crypto';
import type http from 'node:http';
import type { LiveServerConfig } from './config';

const LOOPBACK_ORIGIN_RE = /^http:\/\/(?:127\.0\.0\.1|localhost)(?::\d{1,5})?$/i;

function sha256Buffer(value: string): Buffer {
  return crypto.createHash('sha256').update(value, 'utf8').digest();
}

export function verifyInternalSecret(authHeader: string | undefined, secret: string): boolean {
  if (!secret || typeof authHeader !== 'string') return false;
  const match = /^Bearer\s+(.+)$/i.exec(authHeader.trim());
  if (!match) return false;
  const provided = match[1].trim();
  if (!provided) return false;
  const expectedDigest = sha256Buffer(secret);
  const actualDigest = sha256Buffer(provided);
  return crypto.timingSafeEqual(expectedDigest, actualDigest);
}

export function resolveCorsOrigin(originHeader: string | undefined, config: LiveServerConfig): string | null {
  if (typeof originHeader !== 'string') return null;
  const trimmed = originHeader.trim().replace(/\/+$/, '');
  if (!trimmed) return null;
  if (config.corsOrigins.includes(trimmed)) return trimmed;
  if (config.allowLoopbackCors && LOOPBACK_ORIGIN_RE.test(trimmed)) return trimmed;
  return null;
}

export function applyCorsHeaders(res: http.ServerResponse, origin: string | null): void {
  res.setHeader('Vary', 'Origin');
  if (!origin) return;
  res.setHeader('Access-Control-Allow-Origin', origin);
  res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, PUT, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Live-Token, X-HSB-Client, Range, If-Range');
  res.setHeader('Access-Control-Expose-Headers', 'Content-Length, Content-Range, Accept-Ranges, ETag, X-Mirror-Upstream');
  res.setHeader('Access-Control-Max-Age', '86400');
}

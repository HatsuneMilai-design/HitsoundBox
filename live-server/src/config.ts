export interface LiveServerConfig {
  port: number;
  host: string;
  secret: string;
  corsOrigins: string[];
  allowLoopbackCors: boolean;
  blobDir: string;
  maxTotalBlobBytes: number;
  roomSweepIntervalMs: number;
  trustProxy: boolean;
}

const DEFAULT_CORS_ORIGINS = ['https://hitsoundbox.com', 'https://www.hitsoundbox.com'];
const DEFAULT_MAX_TOTAL_BLOB_BYTES = 4 * 1024 * 1024 * 1024;
const DEFAULT_ROOM_SWEEP_INTERVAL_MS = 30_000;

function parsePositiveInt(raw: string | undefined, fallback: number): number {
  if (!raw) return fallback;
  const n = Number(raw);
  return Number.isSafeInteger(n) && n > 0 ? n : fallback;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): LiveServerConfig {
  const secret = (env.LIVE_SERVER_SECRET ?? '').trim();
  if (!secret) {
    throw new Error('LIVE_SERVER_SECRET is required');
  }
  const corsOrigins = (env.CORS_ORIGINS ?? DEFAULT_CORS_ORIGINS.join(','))
    .split(',')
    .map((s) => s.trim().replace(/\/+$/, ''))
    .filter((s) => /^https?:\/\//i.test(s));
  const allowLoopbackCors = env.ALLOW_LOOPBACK_CORS !== '0' && env.ALLOW_LOOPBACK_CORS !== 'false';
  const trustProxy = env.TRUST_PROXY !== '0' && env.TRUST_PROXY !== 'false';
  return {
    port: parsePositiveInt(env.PORT, 8787),
    host: (env.HOST ?? '0.0.0.0').trim() || '0.0.0.0',
    secret,
    corsOrigins: corsOrigins.length > 0 ? corsOrigins : DEFAULT_CORS_ORIGINS,
    allowLoopbackCors,
    blobDir: (env.BLOB_DIR ?? './data/blobs').trim() || './data/blobs',
    maxTotalBlobBytes: parsePositiveInt(env.MAX_TOTAL_BLOB_BYTES, DEFAULT_MAX_TOTAL_BLOB_BYTES),
    roomSweepIntervalMs: parsePositiveInt(env.ROOM_SWEEP_INTERVAL_MS, DEFAULT_ROOM_SWEEP_INTERVAL_MS),
    trustProxy,
  };
}

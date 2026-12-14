/**
 * settings.ts — server/settings.mjs 的 D1 异步移植（Phase I2: runtime-adjustable ops settings, spec §84）。
 *
 * Stored in the `settings` table (key TEXT PK, value TEXT); every key has a
 * compiled-in default so a fresh/empty DB behaves exactly like pre-I2.
 *
 * Keys (whitelist — unknown keys are rejected):
 *   uploadMaxMB     '1'..'2000'   zip upload body cap (default 200)
 *   allowedFormats  csv subset of wav,ogg,mp3 (default all three)
 *   commentsEnabled '0'|'1'       kill switch for comment posting (default 1)
 *   ratingsEnabled  '0'|'1'       kill switch for rating posting (default 1)
 *   reviewMode      'reupload'|'all'  'all' forces every new library to pending
 *   maxLibrariesPerUser  '1'..'1000'     每人社区库数上限（默认 20；管理员不受限；2026-10-08）
 *   maxStorageMBPerUser  '1'..'102400'   每人音效库 R2 占用上限 MB（含版本快照；默认 50，2026-10-11 由 2048 下调；管理员不受限）
 *   maxEditorStorageMBPerUser '1'..'10240' 每人编辑器云端保存上限 MB（默认 100，2026-10-11 由写死的 1GB 改为可调；管理员不受限）
 */
import { queryAll, queryOne, runSql } from './db';

export const SETTING_KEYS = [
  'uploadMaxMB',
  'allowedFormats',
  'commentsEnabled',
  'ratingsEnabled',
  'reviewMode',
  'maxLibrariesPerUser',
  'maxStorageMBPerUser',
  'maxEditorStorageMBPerUser',
];

export const DEFAULTS: Record<string, string> = {
  uploadMaxMB: '200',
  allowedFormats: 'wav,ogg,mp3',
  commentsEnabled: '1',
  ratingsEnabled: '1',
  reviewMode: 'reupload',
  maxLibrariesPerUser: '20',
  // 2026-10-11 用户定：Cloudflare R2 免费额度共 10 GB，单条音效只有几十到 100 KB。
  maxStorageMBPerUser: '50',
  maxEditorStorageMBPerUser: '100',
};

export const ALL_FORMATS = ['wav', 'ogg', 'mp3'];

/** Raw string value (never null — falls back to the compiled default). */
export async function getSetting(db: D1Database, key: string): Promise<string | null> {
  if (!Object.hasOwn(DEFAULTS, key)) return null;
  try {
    const row = await queryOne(db, 'SELECT value FROM settings WHERE key = ?', [key]);
    if (row && typeof row.value === 'string' && row.value.length > 0) return row.value;
  } catch {
    /* 表尚不存在等早期场景 —— 用默认值 */
  }
  return DEFAULTS[key];
}

/** All settings merged over defaults. */
export async function getAllSettings(db: D1Database): Promise<Record<string, string>> {
  const out = { ...DEFAULTS };
  try {
    for (const row of await queryAll(db, 'SELECT key, value FROM settings')) {
      if (Object.hasOwn(DEFAULTS, row.key) && typeof row.value === 'string') {
        out[row.key] = row.value;
      }
    }
  } catch {
    /* keep defaults */
  }
  return out;
}

/**
 * Validate one key/value pair. Returns an error string or null.
 * Pure — exported for tests.
 */
export function validateSetting(key: string, value: any): string | null {
  if (!SETTING_KEYS.includes(key)) return `未知设置项：${key}`;
  const v = typeof value === 'string' ? value.trim() : String(value ?? '');
  switch (key) {
    case 'uploadMaxMB': {
      const n = Number(v);
      if (!Number.isInteger(n) || n < 1 || n > 2000) return 'uploadMaxMB 需为 1–2000 的整数';
      return null;
    }
    case 'allowedFormats': {
      const list = v
        .split(',')
        .map((s) => s.trim().toLowerCase())
        .filter(Boolean);
      if (list.length === 0) return 'allowedFormats 至少保留一种格式';
      const bad = list.filter((f) => !ALL_FORMATS.includes(f));
      if (bad.length > 0) return `不支持的格式：${bad.join(', ')}（可选 ${ALL_FORMATS.join('/')}）`;
      return null;
    }
    case 'commentsEnabled':
    case 'ratingsEnabled':
      if (v !== '0' && v !== '1') return `${key} 只能是 0 或 1`;
      return null;
    case 'reviewMode':
      if (v !== 'reupload' && v !== 'all') return 'reviewMode 只能是 reupload 或 all';
      return null;
    case 'maxLibrariesPerUser': {
      const n = Number(v);
      if (!Number.isInteger(n) || n < 1 || n > 1000) return 'maxLibrariesPerUser 需为 1–1000 的整数';
      return null;
    }
    case 'maxStorageMBPerUser': {
      const n = Number(v);
      if (!Number.isInteger(n) || n < 1 || n > 102400) return 'maxStorageMBPerUser 需为 1–102400 的整数';
      return null;
    }
    case 'maxEditorStorageMBPerUser': {
      const n = Number(v);
      if (!Number.isInteger(n) || n < 1 || n > 10240) return 'maxEditorStorageMBPerUser 需为 1–10240 的整数';
      return null;
    }
    default:
      return `未知设置项：${key}`;
  }
}

/** Normalize a value for storage (trim + lowercase lists/enums). */
export function normalizeSetting(key: string, value: any): string {
  const v = typeof value === 'string' ? value.trim() : String(value ?? '');
  if (key === 'allowedFormats') {
    return [
      ...new Set(
        v
          .split(',')
          .map((s) => s.trim().toLowerCase())
          .filter(Boolean),
      ),
    ].join(',');
  }
  return v;
}

/** Upsert after validation. Throws Error with a Chinese message on invalid. */
export async function setSetting(db: D1Database, key: string, value: any) {
  const err = validateSetting(key, value);
  if (err) throw new Error(err);
  await runSql(
    db,
    'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
    [key, normalizeSetting(key, value)],
  );
  return getSetting(db, key);
}

// ── typed consumers ──────────────────────────────────────────────────────────

/** Zip upload body cap in bytes（原为 multer fileSize limit；云端用于上传管线校验）。 */
export async function uploadMaxBytes(db: D1Database) {
  const n = Number(await getSetting(db, 'uploadMaxMB'));
  return (Number.isInteger(n) && n >= 1 ? n : 200) * 1024 * 1024;
}

/** 每人社区库数上限。 */
export async function maxLibrariesPerUser(db: D1Database) {
  const n = Number(await getSetting(db, 'maxLibrariesPerUser'));
  return Number.isInteger(n) && n >= 1 ? n : 20;
}

/** 每人音效库 R2 占用上限（字节，含版本快照）。 */
export async function maxStorageBytesPerUser(db: D1Database) {
  const n = Number(await getSetting(db, 'maxStorageMBPerUser'));
  return (Number.isInteger(n) && n >= 1 ? n : 50) * 1024 * 1024;
}

/** 每人编辑器云端保存上限（字节）。 */
export async function maxEditorStorageBytesPerUser(db: D1Database) {
  const n = Number(await getSetting(db, 'maxEditorStorageMBPerUser'));
  return (Number.isInteger(n) && n >= 1 ? n : 100) * 1024 * 1024;
}

/** Allowed audio extensions (lowercase, no dots). */
export async function allowedFormats(db: D1Database) {
  return ((await getSetting(db, 'allowedFormats')) ?? '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
}

export const commentsEnabled = async (db: D1Database) =>
  (await getSetting(db, 'commentsEnabled')) !== '0';
export const ratingsEnabled = async (db: D1Database) =>
  (await getSetting(db, 'ratingsEnabled')) !== '0';
export const reviewMode = (db: D1Database) => getSetting(db, 'reviewMode');

/** Public subset (no auth): what the frontend needs to hide disabled features. */
export async function getPublicSettings(db: D1Database) {
  return {
    uploadMaxMB: Number(await getSetting(db, 'uploadMaxMB')),
    allowedFormats: await allowedFormats(db),
    commentsEnabled: await commentsEnabled(db),
    ratingsEnabled: await ratingsEnabled(db),
    reviewMode: await reviewMode(db),
  };
}

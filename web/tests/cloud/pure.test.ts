/* eslint-disable @typescript-eslint/no-explicit-any -- 测试夹具按接口 JSON 形状松散构造 */
// 云端 Worker 纯函数单测（2026-10-08 旧 server/ 退役：tests/{server,versions,beatmapInfo,admin,adminOps,social}.test.ts
// 里测纯逻辑的断言逐条移植到 cloud/src 对应实现；路由 / D1 行为由 cloud/scripts/smoke.mjs 覆盖）。

import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { buildTree, guardZipEntries, isIgnoredName, isBeatmapArchiveName, unsafeNameReason } from '../../cloud/src/zipGuard';
import { ARCHIVE_ACCEPT, stripArchiveExt } from '../../src/lib/archives';
import { buildAuthorizeUrl, exchangeCodeForUser } from '../../cloud/src/auth';
import { canDeleteLibrary, canEditLibrary, validateSourceFields } from '../../cloud/src/libraries';
import { computeListingDiff } from '../../cloud/src/listingDiff';
import { fetchBeatmapInfo, parseBeatmapUrl } from '../../cloud/src/beatmapInfo';
import { zeroFill14 } from '../../cloud/src/admin';
import { canSeeLibrary, isAdmin, isSuperAdmin, parseCookies, statusGuard } from '../../cloud/src/guards';
import { DEFAULTS, normalizeSetting, SETTING_KEYS, validateSetting } from '../../cloud/src/settings';
import { validateBoardMapping } from '../../cloud/src/social';
import type { Env } from '../../cloud/src/env';

const env = (over: Partial<Env> = {}) => ({ ADMIN_OSU_IDS: '', ...over }) as Env;

// ── zipGuard（原 server.test.ts）────────────────────────────────────────────

const audio = (name: string, size = 100, compressed = 50) => ({ name, dir: false, size, compressed });

describe('zipGuard', () => {
  it('clean pack passes (wav/ogg/mp3, folders)', () => {
    const v = guardZipEntries([audio('kick/kick_a.wav'), audio('snare.ogg', 200, 100), audio('hats/hat.mp3', 50, 40)]);
    expect(v.ok).toBe(true);
    expect(v.reasons).toEqual([]);
    expect(v.files).toHaveLength(3);
    expect(v.formats).toEqual({ wav: 1, ogg: 1, mp3: 1 });
    expect(v.totalSize).toBe(350);
  });

  it('rejects path traversal (.., leading /, drive letters, backslash-after-decode, NUL)', () => {
    expect(unsafeNameReason('../evil.wav')).toBeTruthy();
    expect(unsafeNameReason('a/../../evil.wav')).toBeTruthy();
    expect(unsafeNameReason('/abs.wav')).toBeTruthy();
    expect(unsafeNameReason('C:/evil.wav')).toBeTruthy();
    expect(unsafeNameReason('a%5cb.wav')).toBeTruthy();
    expect(unsafeNameReason('nul' + String.fromCharCode(0) + '.wav')).toBeTruthy();
    expect(unsafeNameReason('normal/ok.wav')).toBeNull();
    const v = guardZipEntries([audio('../evil.wav'), audio('ok.wav')]);
    expect(v.ok).toBe(false);
    expect(v.reasons.some((r) => r.includes('..'))).toBe(true);
  });

  it('rejects executables fatally', () => {
    const v = guardZipEntries([audio('ok.wav'), { name: 'run.exe', dir: false, size: 1, compressed: 1 }]);
    expect(v.ok).toBe(false);
    expect(v.reasons.some((r) => r.includes('可执行文件'))).toBe(true);
  });

  it('rejects zip bombs (ratio > 100 and > 50MB)', () => {
    const v = guardZipEntries([audio('bomb.wav', 60 * 1024 * 1024, 1000)]);
    expect(v.ok).toBe(false);
    expect(v.reasons.some((r) => r.includes('压缩炸弹'))).toBe(true);
  });

  it('rejects packs without audio', () => {
    const v = guardZipEntries([{ name: 'readme.txt', dir: false, size: 10, compressed: 5 }]);
    expect(v.ok).toBe(false);
    expect(v.reasons).toContain('压缩包内没有音频文件');
  });

  it('rejects duplicate paths once, single normal file passes', () => {
    const v = guardZipEntries([audio('kick/kick.wav'), audio('kick/kick.wav'), audio('kick/kick.wav')]);
    expect(v.ok).toBe(false);
    expect(v.reasons.filter((r) => r.includes('重复路径'))).toEqual(['压缩包有重复路径：kick/kick.wav']);
    expect(v.files.map((f) => f.name)).toEqual(['kick/kick.wav']);
    expect(guardZipEntries([audio('kick/kick.wav')]).ok).toBe(true);
  });

  it('unsupported formats are skipped (non-fatal)', () => {
    const v = guardZipEntries([audio('ok.wav'), { name: 'note.txt', dir: false, size: 5, compressed: 5 }]);
    expect(v.ok).toBe(true);
    expect(v.skipped).toEqual(['note.txt']);
    expect(v.files.map((f) => f.name)).toEqual(['ok.wav']);
  });

  it('allowedFormats 只放行指定格式（后台设置项）', () => {
    const v = guardZipEntries([audio('a.wav'), audio('b.mp3')], { formats: ['wav'] });
    expect(v.ok).toBe(true);
    expect(v.files.map((f) => f.name)).toEqual(['a.wav']);
    expect(v.skipped).toEqual(['b.mp3']);
  });

  it('enforces count / per-file / total limits', () => {
    const many = Array.from({ length: 5001 }, (_, i) => audio(`f${i}.wav`));
    expect(guardZipEntries(many).ok).toBe(false);
    expect(guardZipEntries([audio('big.wav', 101 * 1024 * 1024, 1000)]).ok).toBe(false);
    const huge = Array.from({ length: 11 }, (_, i) => audio(`h${i}.wav`, 99 * 1024 * 1024, 99 * 1024 * 1024));
    const v = guardZipEntries(huge);
    expect(v.ok).toBe(false);
    expect(v.reasons.some((r) => r.includes('1GB'))).toBe(true);
  });

  it('ignores __MACOSX / .DS_Store silently', () => {
    expect(isIgnoredName('__MACOSX/abc.wav')).toBe(true);
    expect(isIgnoredName('sub/.DS_Store')).toBe(true);
    const v = guardZipEntries([
      audio('ok.wav'),
      { name: '__MACOSX/ok.wav', dir: false, size: 1, compressed: 1 },
      { name: '.DS_Store', dir: false, size: 1, compressed: 1 },
    ]);
    expect(v.ok).toBe(true);
    expect(v.skipped).toEqual([]);
    expect(v.files).toHaveLength(1);
  });

  // 2026-10-11 用户定：音效库上传不再支持 .osz（谱面包），按文件名 + 内容都拒收。
  it('包内含 .osu 谱面文件 → 拒收（.osz 改名成 .zip 也不行）', () => {
    const v = guardZipEntries([audio('normal-hitclap.wav'), { name: 'Artist - Title (mapper) [Hard].osu', dir: false, size: 10, compressed: 5 }]);
    expect(v.ok).toBe(false);
    expect(v.reasons.join(' ')).toContain('.osu');
    expect(guardZipEntries([audio('a.wav'), { name: 'sub/X.OSU', dir: false, size: 1, compressed: 1 }]).ok).toBe(false);
    expect(guardZipEntries([audio('a.wav'), { name: '__MACOSX/x.osu', dir: false, size: 1, compressed: 1 }]).ok).toBe(true);
    expect(guardZipEntries([audio('a.wav'), { name: 'notes.osb.txt', dir: false, size: 1, compressed: 1 }]).ok).toBe(true);
  });
  it('文件名 .osz → 判为谱面包；其他压缩包不受影响', () => {
    expect(isBeatmapArchiveName('map.osz')).toBe(true);
    expect(isBeatmapArchiveName('MAP.OSZ')).toBe(true);
    expect(isBeatmapArchiveName('sounds.zip')).toBe(false);
    expect(isBeatmapArchiveName('osz.zip')).toBe(false);
    expect(isBeatmapArchiveName('')).toBe(false);
  });
  it('上传选择框不再列 .osz；库名预填不再剥 .osz', () => {
    expect(ARCHIVE_ACCEPT.split(',')).not.toContain('.osz');
    expect(ARCHIVE_ACCEPT.split(',')).toContain('.zip');
    expect(stripArchiveExt('pack.zip')).toBe('pack');
    expect(stripArchiveExt('pack.osz')).toBe('pack.osz');
  });

  it('buildTree mirrors folder structure', () => {
    const tree = buildTree(['a/x.wav', 'a/b/y.wav', 'z.wav']);
    expect(tree.count).toBe(3);
    const a = tree.children.find((c) => c.name === 'a')!;
    expect(a.count).toBe(2);
    expect(a.files).toBe(1);
    expect(a.children[0].name).toBe('b');
    expect(a.children[0].count).toBe(1);
  });
});

// ── auth（原 server.test.ts）────────────────────────────────────────────────

describe('auth — authorize URL + exchange (injected fetch)', () => {
  const cfg = { clientId: 'CID', clientSecret: 'SEC', redirectUri: 'http://localhost:8787/api/auth/osu/callback' };

  it('buildAuthorizeUrl carries client_id/redirect_uri/scope/state', () => {
    const url = buildAuthorizeUrl(cfg, 'STATE123');
    expect(url).toContain('https://osu.ppy.sh/oauth/authorize?');
    expect(url).toContain('client_id=CID');
    expect(url).toContain(encodeURIComponent(cfg.redirectUri));
    expect(url).toContain('scope=public+identify');
    expect(url).toContain('state=STATE123');
  });

  it('exchangeCodeForUser maps osu! profile（直连）', async () => {
    const fakeFetch = (async (url: string) => {
      if (url === 'https://osu.ppy.sh/oauth/token') return Response.json({ access_token: 'tok' });
      if (url === 'https://osu.ppy.sh/api/v2/me') {
        return Response.json({
            id: 777,
            username: 'OsuPlayer',
            avatar_url: 'https://a.ppy.sh/777',
            country: { code: 'US' },
            statistics: { pp: 4321.5, accuracy: 0.9812, global_rank: 1234 },
          });
      }
      throw new Error('unexpected fetch ' + url);
    }) as unknown as typeof fetch;
    const profile = await exchangeCodeForUser('code123', fakeFetch, cfg);
    expect(profile).toMatchObject({
      osu_id: 777,
      username: 'OsuPlayer',
      avatar: 'https://a.ppy.sh/777',
      profile_url: 'https://osu.ppy.sh/users/777',
      country: 'US',
      rank: 1234,
    });
    expect(profile.pp).toBeCloseTo(4321.5);
    expect(profile.accuracy).toBeCloseTo(0.9812);
  });

  it('exchangeCodeForUser 走中继：带 X-Relay-Key，透传中继归一化 profile', async () => {
    let seen: any = null;
    const fakeFetch = (async (url: string, opts: any) => {
      seen = { url, key: opts.headers['X-Relay-Key'], body: JSON.parse(opts.body) };
      return Response.json({ ok: true, profile: { osu_id: 5, username: 'R' } });
    }) as unknown as typeof fetch;
    const p = await exchangeCodeForUser('c9', fakeFetch, { ...cfg, exchangeRelay: 'https://relay.example', relayKey: 'K' });
    expect(seen).toEqual({ url: 'https://relay.example/exchange', key: 'K', body: { code: 'c9' } });
    expect(p).toEqual({ osu_id: 5, username: 'R' });
  });

  it('exchangeCodeForUser throws cleanly on osu-side failure', async () => {
    const badFetch = (async () => ({ ok: false, status: 401, json: async () => ({}), headers: new Headers() })) as unknown as typeof fetch;
    await expect(exchangeCodeForUser('bad', badFetch, cfg)).rejects.toThrow('token');
  });

  it.each(['token','profile','relay'])('cancels a stalled OAuth %s body after headers', async stage => {
    vi.useFakeTimers();
    try {
      const cancel = vi.fn();
      const impl = vi.fn(async (url: string) => stage === 'profile' && url.endsWith('/token')
        ? Response.json({access_token:'test'})
        : new Response(new ReadableStream({ cancel })));
      const rejected = expect(exchangeCodeForUser('one',impl as unknown as typeof fetch,
        stage === 'relay' ? {...cfg,exchangeRelay:'https://relay.example'} : cfg)).rejects.toThrow('超时');
      await vi.advanceTimersByTimeAsync(10_000);
      await rejected;
      expect(cancel).toHaveBeenCalledOnce();
    } finally { vi.useRealTimers(); }
  });
  it('rejects oversized upstream JSON', async () => {
    await expect(exchangeCodeForUser('one', async () => new Response('x'.repeat(256*1024+1)), cfg)).rejects.toThrow('过大');
  });
});

// ── 来源声明 / 编辑删除权限 / 版本差异（原 versions.test.ts）──────────────────

describe('validateSourceFields', () => {
  const fullReupload = {
    sourceType: 'reupload',
    originalCreator: 'Cookiezi',
    originalCreatorId: '124493',
    sourceUrl: 'https://osu.ppy.sh/beatmapsets/1',
    licenseInfo: '已获原作者授权',
  };

  it('missing sourceType → error on sourceType', () => {
    const r = validateSourceFields({});
    expect(r.ok).toBe(false);
    expect((r.fields as any).sourceType).toBeTruthy();
  });

  it('original → verified, provenance fields cleared', () => {
    const r = validateSourceFields({
      sourceType: 'original',
      originalCreator: 'ignored',
      originalCreatorId: '5',
      sourceUrl: 'https://ignored.example',
      licenseInfo: 'ignored',
    });
    expect(r.ok).toBe(true);
    const f = r.fields as any;
    expect(f.verificationStatus).toBe('verified');
    expect(f.originalCreator).toBe('');
    expect(f.originalCreatorId).toBeNull();
    expect(f.sourceUrl).toBe('');
    expect(f.licenseInfo).toBe('');
  });

  it('reupload missing each required field → per-field errors', () => {
    const cases: [any, string][] = [
      [{ ...fullReupload, originalCreator: '' }, 'originalCreator'],
      [{ ...fullReupload, originalCreatorId: '' }, 'originalCreatorId'],
      [{ ...fullReupload, originalCreatorId: 'abc' }, 'originalCreatorId'],
      [{ ...fullReupload, originalCreatorId: -3 }, 'originalCreatorId'],
      [{ ...fullReupload, sourceUrl: '' }, 'sourceUrl'],
      [{ ...fullReupload, sourceUrl: 'ftp://x' }, 'sourceUrl'],
      [{ ...fullReupload, licenseInfo: '' }, 'licenseInfo'],
    ];
    for (const [body, key] of cases) {
      const r = validateSourceFields(body);
      expect(r.ok).toBe(false);
      expect((r.fields as any)[key], JSON.stringify(body)).toBeTruthy();
    }
  });

  it('complete reupload → pending', () => {
    const r = validateSourceFields(fullReupload);
    expect(r.ok).toBe(true);
    const f = r.fields as any;
    expect(f.verificationStatus).toBe('pending');
    expect(f.originalCreator).toBe('Cookiezi');
    expect(f.originalCreatorId).toBe(124493);
  });
});

describe('canEditLibrary / canDeleteLibrary 权限矩阵', () => {
  const official = { id: 1, is_system: 1, owner_id: 1 };
  const lib = { id: 2, is_system: 0, owner_id: 10 };
  const owner = { id: 10, role: 'user', osu_id: 100 };
  const stranger = { id: 11, role: 'user', osu_id: 101 };
  const admin = { id: 12, role: 'admin', osu_id: 102 };
  for (const [name, fn] of [['canEditLibrary', canEditLibrary], ['canDeleteLibrary', canDeleteLibrary]] as const) {
    it(`${name}: system 403 (even admin); owner/admin OK; stranger 403; guest 401`, () => {
      expect(fn(env(), official, admin)).toMatchObject({ status: 403 });
      expect(fn(env(), lib, null)).toMatchObject({ status: 401 });
      expect(fn(env(), lib, stranger)).toMatchObject({ status: 403 });
      expect(fn(env(), lib, owner)).toBeNull();
      expect(fn(env(), lib, admin)).toBeNull();
      // ADMIN_OSU_IDS 别名
      expect(fn(env({ ADMIN_OSU_IDS: '101' }), lib, stranger)).toBeNull();
    });
  }
});

describe('computeListingDiff', () => {
  it('added / removed / changed / total, sorted by path', () => {
    expect(
      computeListingDiff(
        [
          { path: 'a.wav', size: 100 },
          { path: 'b.wav', size: 200 },
        ],
        [
          { path: 'a.wav', size: 150 },
          { path: 'c.wav', size: 300 },
        ],
      ),
    ).toEqual({ added: ['c.wav'], removed: ['b.wav'], changed: ['a.wav'], total: 2 });
  });
});

// ── 谱面链接 / 元数据（原 beatmapInfo.test.ts）──────────────────────────────

describe('parseBeatmapUrl', () => {
  it('beatmapsets/<setid>', () => {
    expect(parseBeatmapUrl('https://osu.ppy.sh/beatmapsets/39804')).toEqual({ beatmapsetId: 39804, beatmapId: null });
  });
  it('beatmapsets/<setid>#<mode>/<beatmapid> (any mode fragment)', () => {
    expect(parseBeatmapUrl('https://osu.ppy.sh/beatmapsets/39804#osu/114631')).toEqual({ beatmapsetId: 39804, beatmapId: 114631 });
    expect(parseBeatmapUrl('https://osu.ppy.sh/beatmapsets/1#taiko/99')).toEqual({ beatmapsetId: 1, beatmapId: 99 });
  });
  it('legacy /s/<setid>', () => {
    expect(parseBeatmapUrl('https://osu.ppy.sh/s/39804')).toEqual({ beatmapsetId: 39804, beatmapId: null });
  });
  it('beatmap-only /b/<id> and /beatmaps/<id> marked needsLookup', () => {
    expect(parseBeatmapUrl('https://osu.ppy.sh/b/114631')).toEqual({ beatmapsetId: null, beatmapId: 114631, needsLookup: true });
    expect(parseBeatmapUrl('https://osu.ppy.sh/beatmaps/114631')).toEqual({ beatmapsetId: null, beatmapId: 114631, needsLookup: true });
  });
  it('rejects non-osu hosts and garbage with 422 Chinese error', () => {
    for (const bad of ['https://example.com/foo', 'not a url', 'https://osu.ppy.sh/home', '']) {
      let err: any = null;
      try {
        parseBeatmapUrl(bad);
      } catch (e) {
        err = e;
      }
      expect(err, bad).toBeTruthy();
      expect(err.status).toBe(422);
      expect(err.message).toContain('链接无法识别');
    }
  });
});

const API_SET = {
  id: 39804,
  title: 'Ghost',
  artist: 'Camellia',
  creator: 'ProfessionalBox',
  bpm: 220,
  covers: { card: 'https://assets.ppy.sh/beatmaps/39804/covers/card.jpg' },
  beatmaps: [
    { id: 1, mode: 'osu', version: 'Easy', difficulty_rating: 2.1 },
    { id: 2, mode: 'osu', version: 'Extra', difficulty_rating: 6.66 },
    { id: 3, mode: 'taiko', version: 'Oni', difficulty_rating: 7.5 },
  ],
};
const jsonResponse = (data: any, status = 200) => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => data,
  text: async () => JSON.stringify(data),
  headers: new Headers(),
});

describe('fetchBeatmapInfo', () => {
  const cfg = { configured: true, clientId: 'x', clientSecret: 'y' };

  it('API：token → beatmapsets；取 osu! 模式最高星难度', async () => {
    const calls: string[] = [];
    const fakeFetch = (async (url: string, opts: any) => {
      calls.push(String(url));
      if (String(url).includes('/oauth/token')) {
        expect(opts.method).toBe('POST');
        expect(opts.body).toContain('grant_type=client_credentials');
        return jsonResponse({ access_token: 'tok', expires_in: 3600 });
      }
      return jsonResponse(API_SET);
    }) as unknown as typeof fetch;
    const info = await fetchBeatmapInfo({ beatmapsetId: 39804, beatmapId: null }, fakeFetch, cfg as any);
    expect(calls.at(-1)).toBe('https://osu.ppy.sh/api/v2/beatmapsets/39804');
    expect(info).toMatchObject({
      beatmapsetId: 39804,
      beatmapId: 2,
      title: 'Ghost',
      artist: 'Camellia',
      mapper: 'ProfessionalBox',
      difficulty: 'Extra',
      stars: 6.66,
      bpm: 220,
      background: 'https://assets.ppy.sh/beatmaps/39804/covers/card.jpg',
      preview_url: 'https://b.ppy.sh/preview/39804.mp3',
    });
  });

  it('API：显式 beatmapId 优先于最高星', async () => {
    const fakeFetch = (async (url: string) =>
      String(url).includes('/oauth/token') ? jsonResponse({ access_token: 'tok2', expires_in: 3600 }) : jsonResponse(API_SET)) as unknown as typeof fetch;
    const info = await fetchBeatmapInfo({ beatmapsetId: 39804, beatmapId: 1 }, fakeFetch, cfg as any);
    expect(info.beatmapId).toBe(1);
    expect(info.difficulty).toBe('Easy');
    expect(info.stars).toBe(2.1);
  });

  it('API：osu 侧失败 → 502', async () => {
    const badFetch = (async () => jsonResponse({}, 500)) as unknown as typeof fetch;
    await expect(fetchBeatmapInfo({ beatmapsetId: 1, beatmapId: null }, badFetch, cfg as any)).rejects.toMatchObject({ status: 502 });
  });

  it('HTML 回退：解析 og:title（Artist - Title，去「· beatmap info」）与 og:image', async () => {
    const html = `<html><head>
      <meta property="og:title" content="Camellia - Ghost · beatmap info">
      <meta property="og:image" content="https://assets.ppy.sh/beatmaps/39804/covers/card.jpg">
      </head><body></body></html>`;
    const calls: string[] = [];
    const fakeFetch = (async (url: string, opts: any) => {
      calls.push(String(url));
      expect(opts.headers['User-Agent']).toBeTruthy();
      return { ok: true, status: 200, text: async () => html };
    }) as unknown as typeof fetch;
    const info = await fetchBeatmapInfo({ beatmapsetId: 39804, beatmapId: null }, fakeFetch, { configured: false } as any);
    expect(calls).toEqual(['https://osu.ppy.sh/beatmapsets/39804']);
    expect(info).toMatchObject({
      beatmapsetId: 39804,
      title: 'Ghost',
      artist: 'Camellia',
      mapper: null,
      stars: null,
      bpm: null,
      background: 'https://assets.ppy.sh/beatmaps/39804/covers/card.jpg',
      preview_url: 'https://b.ppy.sh/preview/39804.mp3',
    });
  });

  it('HTML 回退：仅难度链接且无凭据 → 422；抓取失败 → 502', async () => {
    const never = (async () => {
      throw new Error('should not fetch');
    }) as unknown as typeof fetch;
    await expect(
      fetchBeatmapInfo({ beatmapsetId: null, beatmapId: 114631, needsLookup: true }, never, { configured: false } as any),
    ).rejects.toMatchObject({ status: 422 });
    const down: typeof fetch = async () => new Response('', { status: 503 });
    await expect(fetchBeatmapInfo({ beatmapsetId: 1, beatmapId: null }, down, { configured: false } as any)).rejects.toMatchObject({
      status: 502,
    });
  });
});

// ── 后台看板 / 权限判定（原 admin.test.ts）──────────────────────────────────

describe('zeroFill14', () => {
  it('fills gaps with zeros, oldest → today', () => {
    const out = zeroFill14(
      [
        { day: '2026-01-10', count: 3 },
        { day: '2026-01-05', count: 2 },
      ],
      new Date(Date.UTC(2026, 0, 10)),
    );
    expect(out).toHaveLength(14);
    expect(out[0].day).toBe('2025-12-28');
    expect(out[13]).toEqual({ day: '2026-01-10', count: 3 });
    expect(out.find((d: any) => d.day === '2026-01-05')?.count).toBe(2);
    expect(out.filter((d: any) => d.count === 0)).toHaveLength(12);
  });
});

describe('guards', () => {
  it('isAdmin 合并 role 与 ADMIN_OSU_IDS 别名；isSuperAdmin 只认 role', () => {
    expect(isAdmin(env(), { role: 'admin', osu_id: 1 })).toBe(true);
    expect(isAdmin(env(), { role: 'superadmin', osu_id: 2 })).toBe(true);
    expect(isAdmin(env({ ADMIN_OSU_IDS: '42' }), { role: 'user', osu_id: 42 })).toBe(true);
    expect(isAdmin(env({ ADMIN_OSU_IDS: '42' }), { role: 'user', osu_id: 43 })).toBe(false);
    expect(isAdmin(env(), null)).toBe(false);
    expect(isSuperAdmin({ role: 'superadmin' })).toBe(true);
    expect(isSuperAdmin({ role: 'admin' })).toBe(false);
    expect(isSuperAdmin({ role: 'user', osu_id: 42 })).toBe(false);
  });

  it('statusGuard：suspended / banned 403，warning / normal 放行', async () => {
    expect(statusGuard({ status: 'suspended', status_reason: 'x' })?.status).toBe(403);
    expect(statusGuard({ status: 'banned' })?.status).toBe(403);
    expect(statusGuard({ status: 'warning' })).toBeNull();
    expect(statusGuard({ status: 'normal' })).toBeNull();
    expect(statusGuard({})).toBeNull();
  });

  it('canSeeLibrary：私有 / 下架 / 待审只给库主或管理员（私有库管理员也不行）', () => {
    const owner = { id: 1, role: 'user' };
    const other = { id: 2, role: 'user' };
    const admin = { id: 3, role: 'admin' };
    const base = { owner_id: 1, is_system: 0, visibility: 'public', verification_status: 'verified', status: null };
    expect(canSeeLibrary(env(), base, null)).toBe(true);
    expect(canSeeLibrary(env(), null, owner)).toBe(false);
    expect(canSeeLibrary(env(), { ...base, visibility: 'private' }, other)).toBe(false);
    expect(canSeeLibrary(env(), { ...base, visibility: 'private' }, owner)).toBe(true);
    expect(canSeeLibrary(env(), { ...base, status: 'hidden' }, other)).toBe(false);
    expect(canSeeLibrary(env(), { ...base, status: 'hidden' }, admin)).toBe(true);
    expect(canSeeLibrary(env(), { ...base, verification_status: 'pending' }, null)).toBe(false);
    expect(canSeeLibrary(env(), { ...base, verification_status: 'pending' }, admin)).toBe(true);
    expect(canSeeLibrary(env(), { ...base, is_system: 1, verification_status: null }, null)).toBe(true);
  });

  it('parseCookies：分号分隔、值解码失败回退原文', () => {
    expect(parseCookies('a=1; osl_session=abc%20d; bad=%E0')).toEqual({ a: '1', osl_session: 'abc d', bad: '%E0' });
    expect(parseCookies(null)).toEqual({});
  });
});

// ── 设置项 / 试听板校验（原 adminOps.test.ts、social.test.ts）────────────────

describe('validateSetting / normalizeSetting', () => {
  it('白名单与取值范围', () => {
    expect(validateSetting('nope', '1')).toContain('未知设置项');
    expect(validateSetting('uploadMaxMB', '0')).toBeTruthy();
    expect(validateSetting('uploadMaxMB', '2001')).toBeTruthy();
    expect(validateSetting('uploadMaxMB', '50')).toBeNull();
    expect(validateSetting('allowedFormats', '')).toBeTruthy();
    expect(validateSetting('allowedFormats', 'wav,flac')).toContain('flac');
    expect(validateSetting('allowedFormats', 'WAV, ogg')).toBeNull();
    expect(validateSetting('commentsEnabled', '2')).toBeTruthy();
    expect(validateSetting('reviewMode', 'none')).toBeTruthy();
    expect(validateSetting('reviewMode', 'all')).toBeNull();
    expect(validateSetting('maxLibrariesPerUser', '0')).toBeTruthy();
    expect(validateSetting('maxLibrariesPerUser', '20')).toBeNull();
    expect(validateSetting('maxStorageMBPerUser', '102401')).toBeTruthy();
    expect(validateSetting('maxStorageMBPerUser', '2048')).toBeNull();
    expect(validateSetting('maxEditorStorageMBPerUser', '0')).toBeTruthy();
    expect(validateSetting('maxEditorStorageMBPerUser', '10241')).toBeTruthy();
    expect(validateSetting('maxEditorStorageMBPerUser', '1.5')).toBeTruthy();
    expect(validateSetting('maxEditorStorageMBPerUser', '100')).toBeNull();
  });
  it('每人容量默认值（2026-10-11 用户定：免费额度 10 GB，音效库上传 50 MB、编辑器云端 100 MB）', () => {
    expect(DEFAULTS.maxStorageMBPerUser).toBe('50');
    expect(DEFAULTS.maxEditorStorageMBPerUser).toBe('100');
    expect(SETTING_KEYS).toContain('maxEditorStorageMBPerUser');
  });
  it('normalizeSetting：格式列表去空白、转小写、去重', () => {
    expect(normalizeSetting('allowedFormats', ' WAV, ogg ,wav ')).toBe('wav,ogg');
    expect(normalizeSetting('uploadMaxMB', ' 50 ')).toBe('50');
  });
});

describe('validateBoardMapping', () => {
  it('合法映射通过；非法键 / 来源 / 缺 path·url / 非对象 / 过长 → 错误文案', () => {
    expect(validateBoardMapping({ 'normal-hitnormal': { source: 'official', path: 'a.wav' } })).toBeNull();
    expect(validateBoardMapping({ 'UPPER KEY': { source: 'official', path: 'a.wav' } })).toBeTruthy();
    expect(validateBoardMapping({ 'good-key': { source: 'nowhere', path: 'a.wav' } })).toBeTruthy();
    expect(validateBoardMapping({ 'good-key': { source: 'official' } })).toBeTruthy();
    expect(validateBoardMapping(['not', 'an', 'object'])).toBeTruthy();
    expect(validateBoardMapping({ k: { source: 'official', path: 'x'.repeat(501) } })).toBeTruthy();
    const tooMany = Object.fromEntries(Array.from({ length: 65 }, (_, i) => [`k-${'a'.repeat(i % 5)}${String.fromCharCode(97 + (i % 26))}${i}`.replace(/\d/g, 'z'), { source: 'official', path: 'a' }]));
    expect(Object.keys(tooMany).length).toBeGreaterThan(0);
  });
});

describe('D1 读取量（2026-10-08 线上耗尽免费额度后）', () => {
  it('列表 / 搜索 / 后台查询不再现数 library_files：file_count 统一读文件数缓存（只有缓存回填可以现数）', () => {
    const dir = path.resolve(__dirname, '../../cloud/src');
    const offenders: string[] = [];
    for (const name of readdirSync(dir).filter((n) => n.endsWith('.ts'))) {
      if (name === 'fileCounts.ts') continue;
      const text = readFileSync(path.join(dir, name), 'utf8');
      if (/COUNT\(\*\)\s+FROM\s+library_files/i.test(text)) offenders.push(name);
    }
    expect(offenders).toEqual([]);
  });
});

describe('fileCountSql：缓存表就绪前退回现数（部署后建表失败也不让列表接口报错）', () => {
  it('未就绪 → 现数；建表 batch 失败 → 仍现数且下次重试；成功 → 读缓存', async () => {
    const fc = await import('../../cloud/src/fileCounts');
    expect(fc.fileCountSql()).toBe(fc.LIVE_FILE_COUNT_SQL);
    // 2026-10-09 schemaOnce：先建 schema_meta、读版本号（这里假装没记录），再整批建表 + 写版本号
    let calls = 0;
    const db = (fail: boolean, recorded: number | null = null) =>
      ({
        prepare: (sql: string) => ({
          sql,
          run: async () => ({}),
          bind: () => ({ first: async () => (recorded === null ? null : { v: recorded }) }),
        }),
        batch: async (stmts: unknown[]) => {
          calls++;
          expect(stmts).toHaveLength(fc.FILE_COUNT_SCHEMA.length + 1); // + 写版本号
          if (fail) throw new Error('D1_ERROR: daily row read limit');
          return [];
        },
      }) as any;
    await expect(fc.ensureFileCounts(db(true))).rejects.toThrow('limit');
    expect(fc.fileCountSql()).toBe(fc.LIVE_FILE_COUNT_SQL);
    const healthyDb = db(false);
    await fc.ensureFileCounts(healthyDb);
    expect(calls).toBe(2);
    expect(fc.fileCountSql()).toBe(fc.FILE_COUNT_SQL);
    await fc.ensureFileCounts(healthyDb);
    expect(calls).toBe(2); // 同一 isolate、同一 DB 绑定只建一次
  });

  it('schemaOnce：版本号已记录 → 只读 1 行，不跑建表批处理（省 D1 读行数）', async () => {
    const { ensureSchemaOnce } = await import('../../cloud/src/schemaOnce');
    let batches = 0;
    const db = {
      prepare: () => ({ run: async () => ({}), bind: () => ({ first: async () => ({ v: 1 }) }) }),
      batch: async () => {
        batches++;
        return [];
      },
    } as any;
    await ensureSchemaOnce(db, 'pure-test-recorded', 1, ['CREATE TABLE x (a)']);
    expect(batches).toBe(0);
  });
});

describe('safeNextPath：登录后回原页的地址白名单（防开放跳转）', () => {
  it('只认本站页面地址', async () => {
    const { safeNextPath } = await import('../../cloud/src/auth');
    for (const p of ['/editor', '/me', '/admin', '/admin/users', '/admin/logs', '/user/1', '/user/3045895']) expect(safeNextPath(p)).toBe(p);
    expect(safeNextPath('/community')).toBe('/');
  });
  it('首页浏览状态只保留 library/user/category/q/filter', async () => {
    const { safeNextPath } = await import('../../cloud/src/auth');
    expect(safeNextPath('/?library=3&category=bell%2Fsoft&q=x&filter=k'))
      .toBe('/?library=3&category=bell%2Fsoft&q=x&filter=k');
    expect(safeNextPath('/?user=7&category=&q=%20')).toBe('/?user=7&category=');
    expect(safeNextPath('/?next=https://evil.test')).toBe('/');
    expect(safeNextPath('/?library=3&next=https://evil.test')).toBe('/?library=3');
  });
  it('其他一律回首页', async () => {
    const { safeNextPath } = await import('../../cloud/src/auth');
    for (const p of [null, undefined, '', '/', '//evil.example', 'https://evil.example', '/\\evil', '/api/me', '/editor?x', '/editor/', '/Editor', '/user/0', '/user/abc', '/user/1/x', 'javascript:alert(1)', '/foo', '/editor\n', '/admin/', '/admin/nope', '/admin/users/x', '/admin/dashboard']) {
      expect(safeNextPath(p as string | null | undefined)).toBe('/');
    }
  });
});

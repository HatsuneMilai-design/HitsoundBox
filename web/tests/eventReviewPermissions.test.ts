import { describe, expect, it, vi } from 'vitest';
import {
  apiEventReviewConfigPut,
  apiEventReviewGet,
  apiEventReviewReviewerAdd,
  apiEventReviewReviewerDelete,
  apiEventReviewReviewerPatch,
  apiEventReviewSubmissionDelete,
  apiEventReviewSubmissionPatch,
} from '../cloud/src/eventReviews';
import { requireRole } from '../cloud/src/guards';

type UserRow = {
  id: number;
  osu_id: number;
  username: string;
  avatar: string;
  role: string;
  status?: string;
};

type ReviewerEntry = { osuId: number; role: 'reviewer' | 'lead' };

function createMockDb(options: {
  sessionUser: UserRow | null;
  reviewers: Array<number | ReviewerEntry>;
}) {
  let reviewerRows: ReviewerEntry[] = options.reviewers.map((r) =>
    typeof r === 'number' ? { osuId: r, role: 'reviewer' } : r,
  );
  let configRow = {
    title: '测试活动',
    description: '规则',
    qq_group: '123456',
    qq_group_note: '加群',
    is_open: 1,
    require_qq: 1,
    deadline_at: null as number | null,
    max_per_user: 1,
    updated_at: 1000,
  };

  const makeStmt = (sql: string, bound: unknown[] = []) => ({
    bind: (...args: unknown[]) => makeStmt(sql, args),
    first: async <T = Record<string, unknown>>() => {
      if (sql.includes('FROM sessions')) {
        return (options.sessionUser ? { ...options.sessionUser } : null) as T | null;
      }
      if (sql.includes('SELECT feature_type FROM event_posts')) {
        return { feature_type: 'beatmap_review' } as T;
      }
      if (sql.includes('UPDATE event_review_submissions SET withdrawing=1')) {
        const isAdminFlag = Number(bound[3]) === 1;
        const actorOsuId = Number(bound[4]);
        if (isAdminFlag || reviewerRows.some((r) => r.osuId === actorOsuId)) {
          return { osz_r2_key: null } as T;
        }
        return null;
      }
      if (sql.includes('SELECT 1 FROM event_review_submissions')) {
        return { 1: 1 } as T;
      }
      if (sql.includes('COUNT(*) AS total') && sql.includes('FROM event_review_submissions')) {
        return {total:0,pending:0,approved:0,rejected:0,mine:0} as T;
      }
      if (sql.includes('FROM event_review_configs')) {
        return { ...configRow } as T;
      }
      if (sql.includes('SELECT role FROM event_review_reviewers') || sql.includes('SELECT * FROM event_review_reviewers')) {
        const osuId = Number(bound[1]);
        const found = reviewerRows.find((r) => r.osuId === osuId);
        return (found ? { osu_id: found.osuId, role: found.role } : null) as T | null;
      }
      if (sql.includes('SELECT 1 FROM event_review_reviewers')) {
        const osuId = Number(bound[1]);
        return (reviewerRows.some((r) => r.osuId === osuId) ? { 1: 1 } : null) as T | null;
      }
      return null;
    },
    all: async <T = Record<string, unknown>>() => {
      if (sql.includes('FROM event_review_reviewers r')) {
        return {
          results: reviewerRows.map((r) => ({
            osuId: r.osuId,
            username: `user_${r.osuId}`,
            avatar: '',
            role: r.role,
            createdAt: 1000,
          })) as T[],
        };
      }
      if (sql.includes('FROM event_review_submissions')) {
        return { results: [] as T[] };
      }
      return { results: [] as T[] };
    },
    run: async () => {
      if (sql.startsWith('UPDATE event_review_configs')) {
        const isAdminFlag = Number(bound[13]) === 1;
        const osuId = Number(bound[14]);
        if (!isAdminFlag && !reviewerRows.some((r) => r.osuId === osuId)) {
          return { meta: { changes: 0 } };
        }
        configRow = {
          ...configRow,
          title: String(bound[0]),
          description: String(bound[1]),
          qq_group: String(bound[2]),
          qq_group_note: String(bound[3]),
          is_open: Number(bound[4]),
          require_qq: bound[5] === null ? configRow.require_qq : Number(bound[5]),
          deadline_at: bound[6] as number | null,
          max_per_user: Number(bound[7]),
          updated_at: Number(bound[10]),
        };
        return { meta: { changes: 1 } };
      }
      if (sql.startsWith('INSERT OR IGNORE INTO event_review_reviewers')) {
        const osuId = Number(bound[1]);
        const role: 'reviewer' | 'lead' = bound.length >= 6 ? 'reviewer' : (bound[2] === 'lead' ? 'lead' : 'reviewer');
        if (bound.length >= 6) {
          const actorOsuId = Number(bound[5]);
          if (!reviewerRows.some((r) => r.osuId === actorOsuId && r.role === 'lead')) {
            return { meta: { changes: 0 } };
          }
        }
        if (!reviewerRows.some((r) => r.osuId === osuId)) reviewerRows.push({ osuId, role });
        return { meta: { changes: 1 } };
      }
      if (sql.startsWith('UPDATE event_review_reviewers SET role=?')) {
        const role: 'reviewer' | 'lead' = bound[0] === 'lead' ? 'lead' : 'reviewer';
        const osuId = Number(bound[2]);
        const idx = reviewerRows.findIndex((r) => r.osuId === osuId);
        if (idx < 0) return { meta: { changes: 0 } };
        reviewerRows[idx] = { ...reviewerRows[idx], role };
        return { meta: { changes: 1 } };
      }
      if (sql.startsWith('DELETE FROM event_review_reviewers')) {
        const osuId = Number(bound[1]);
        const before = reviewerRows.length;
        if (sql.includes("role='reviewer'")) {
          const actorOsuId = Number(bound[3]);
          if (!reviewerRows.some((r) => r.osuId === actorOsuId && r.role === 'lead')) {
            return { meta: { changes: 0 } };
          }
          reviewerRows = reviewerRows.filter((r) => !(r.osuId === osuId && r.role === 'reviewer'));
        } else {
          reviewerRows = reviewerRows.filter((r) => r.osuId !== osuId);
        }
        return { meta: { changes: before - reviewerRows.length } };
      }
      return { meta: { changes: 0 } };
    },
  });

  return {
    prepare: vi.fn((sql: string) => makeStmt(sql)),
    batch: vi.fn(async (stmts: unknown[]) => stmts.map(() => ({ meta: { changes: 1 } }))),
  } as unknown as D1Database;
}

function makeEnv(sessionUser: UserRow | null, reviewers: Array<number | ReviewerEntry> = [2002]) {
  return {
    DB: createMockDb({ sessionUser, reviewers }),
    ADMIN_OSU_IDS: '9999',
  } as unknown as Parameters<typeof apiEventReviewGet>[1];
}

function makeRequest(method: string, body?: unknown, withCookie = true) {
  return new Request('https://hitsoundbox.com/api/event-posts/post-1/review', {
    method,
    headers: {
      ...(withCookie ? { Cookie: 'osl_session=valid-token' } : {}),
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
}

const configPayload = {
  title: '新标题',
  description: '新规则',
  qqGroup: '654321',
  qqGroupNote: '群内说明',
  isOpen: true,
  deadlineAt: null,
  maxPerUser: 2,
};

describe('eventReview permissions', () => {
  it('allows everyone (including guests) to read reviewers list', async () => {
    const res = await apiEventReviewGet(makeRequest('GET', undefined, false), makeEnv(null, [2002, 3003]), 'post-1');
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.reviewers.map((r: { osuId: number }) => r.osuId)).toEqual([2002, 3003]);
    expect(data.viewer).toEqual({
      isAdmin: false,
      isLead: false,
      isReviewer: false,
      canReview: false,
      canFinalize: false,
      canManageReviewers: false,
      myActiveCount: 0,
    });
  });

  it('rejects config update for guests (401) and normal users (403)', async () => {
    const guestRes = await apiEventReviewConfigPut(makeRequest('PUT', configPayload, false), makeEnv(null), 'post-1');
    expect(guestRes.status).toBe(401);

    const normalUser: UserRow = { id: 1, osu_id: 1001, username: 'normal', avatar: '', role: 'user', status: 'active' };
    const normalRes = await apiEventReviewConfigPut(makeRequest('PUT', configPayload), makeEnv(normalUser), 'post-1');
    expect(normalRes.status).toBe(403);
  });

  it('allows reviewers and admins to update config', async () => {
    const reviewerUser: UserRow = { id: 2, osu_id: 2002, username: 'rev', avatar: '', role: 'user', status: 'active' };
    const revRes = await apiEventReviewConfigPut(makeRequest('PUT', configPayload), makeEnv(reviewerUser), 'post-1');
    expect(revRes.status).toBe(200);
    const revData = await revRes.json();
    expect(revData.config.title).toBe('新标题');

    const adminUser: UserRow = { id: 9, osu_id: 9999, username: 'admin', avatar: '', role: 'admin', status: 'active' };
    const adminRes = await apiEventReviewConfigPut(makeRequest('PUT', configPayload), makeEnv(adminUser), 'post-1');
    expect(adminRes.status).toBe(200);
  });

  it('restricts adding and removing reviewers strictly to admins', async () => {
    const normalUser: UserRow = { id: 1, osu_id: 1001, username: 'normal', avatar: '', role: 'user', status: 'active' };
    const reviewerUser: UserRow = { id: 2, osu_id: 2002, username: 'rev', avatar: '', role: 'user', status: 'active' };
    const adminUser: UserRow = { id: 9, osu_id: 9999, username: 'admin', avatar: '', role: 'admin', status: 'active' };

    expect((await apiEventReviewReviewerAdd(makeRequest('POST', { osuId: 3003 }), makeEnv(normalUser), 'post-1')).status).toBe(403);
    expect((await apiEventReviewReviewerAdd(makeRequest('POST', { osuId: 3003 }), makeEnv(reviewerUser), 'post-1')).status).toBe(403);
    expect((await apiEventReviewReviewerDelete(makeRequest('DELETE'), makeEnv(normalUser), 'post-1', '2002')).status).toBe(403);
    expect((await apiEventReviewReviewerDelete(makeRequest('DELETE'), makeEnv(reviewerUser), 'post-1', '2002')).status).toBe(403);

    const addRes = await apiEventReviewReviewerAdd(makeRequest('POST', { osuId: 3003 }), makeEnv(adminUser), 'post-1');
    expect(addRes.status).toBe(200);
    const delRes = await apiEventReviewReviewerDelete(makeRequest('DELETE'), makeEnv(adminUser), 'post-1', '2002');
    expect(delRes.status).toBe(200);
  });

  it('grants lead finalize and normal-reviewer management while blocking admin backend and lead promotion', async () => {
    const leadUser: UserRow = { id: 3, osu_id: 3003, username: 'lead', avatar: '', role: 'user', status: 'active' };
    const adminUser: UserRow = { id: 9, osu_id: 9999, username: 'admin', avatar: '', role: 'admin', status: 'active' };
    const reviewerUser: UserRow = { id: 2, osu_id: 2002, username: 'rev', avatar: '', role: 'user', status: 'active' };
    const env = makeEnv(leadUser, [
      { osuId: 2002, role: 'reviewer' },
      { osuId: 3003, role: 'lead' },
      { osuId: 4004, role: 'lead' },
    ]);

    const getRes = await apiEventReviewGet(makeRequest('GET'), env, 'post-1');
    expect(getRes.status).toBe(200);
    const getData = await getRes.json();
    expect(getData.viewer).toEqual({
      isAdmin: false,
      isLead: true,
      isReviewer: true,
      canReview: true,
      canFinalize: true,
      canManageReviewers: true,
      myActiveCount: 0,
    });

    // Lead cannot enter admin backend
    const adminGuard = await requireRole(makeRequest('GET'), env, 'admin');
    expect('res' in adminGuard && adminGuard.res.status).toBe(403);

    // Lead can add/remove normal reviewers, but cannot add/promote/remove leads
    expect((await apiEventReviewReviewerAdd(makeRequest('POST', { osuId: 5005, role: 'reviewer' }), env, 'post-1')).status).toBe(200);
    expect((await apiEventReviewReviewerAdd(makeRequest('POST', { osuId: 6006, role: 'lead' }), env, 'post-1')).status).toBe(403);
    expect((await apiEventReviewReviewerPatch(makeRequest('PATCH', { role: 'lead' }), env, 'post-1', '2002')).status).toBe(403);
    expect((await apiEventReviewReviewerDelete(makeRequest('DELETE'), env, 'post-1', '4004')).status).toBe(403);
    expect((await apiEventReviewReviewerDelete(makeRequest('DELETE'), env, 'post-1', '2002')).status).toBe(200);

    // Admin can promote/demote reviewer roles
    const adminEnv = makeEnv(adminUser, [{ osuId: 2002, role: 'reviewer' }]);
    const promoteRes = await apiEventReviewReviewerPatch(makeRequest('PATCH', { role: 'lead' }), adminEnv, 'post-1', '2002');
    expect(promoteRes.status).toBe(200);
    const promoteData = await promoteRes.json();
    expect(promoteData.reviewers[0].role).toBe('lead');

    // Normal reviewer cannot finalize submission status, but can withdraw submissions
    const revEnv = makeEnv(reviewerUser, [{ osuId: 2002, role: 'reviewer' }]);
    expect((await apiEventReviewSubmissionPatch(makeRequest('PATCH', { status: 'approved' }), revEnv, 'post-1', 'sub-1')).status).toBe(403);
    expect((await apiEventReviewSubmissionDelete(makeRequest('DELETE'), revEnv, 'post-1', 'sub-1')).status).toBe(200);

    // Non-reviewer / non-owner cannot withdraw
    const normalUser: UserRow = { id: 1, osu_id: 1001, username: 'normal', avatar: '', role: 'user', status: 'active' };
    expect((await apiEventReviewSubmissionDelete(makeRequest('DELETE'), makeEnv(normalUser, [{ osuId: 2002, role: 'reviewer' }]), 'post-1', 'sub-1')).status).toBe(403);
  });
});

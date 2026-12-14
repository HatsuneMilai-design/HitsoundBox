import { afterEach, describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { securityDbFixture } from './securityDbFixture';
import { quotaFixture } from './quotaFixture';
import { createSession } from '../../cloud/src/db';
import { ensureEditorSchema } from '../../cloud/src/editorSaves';
import {
  apiWorkshopBlobGet,
  apiWorkshopBlobPut,
  apiWorkshopProjectCreate,
  apiWorkshopProjectDelete,
  apiWorkshopProjectGet,
  apiWorkshopProjectsList,
} from '../../cloud/src/workshopProjects';
import { DEFAULT_PATCH } from '../../src/workshop/model';

const open: { close(): void }[] = [];
afterEach(() => open.splice(0).forEach((db) => db.close()));

const shaOf = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const projectA = 'aaaaaaaa-0000-4000-8000-000000000001';
const projectB = 'bbbbbbbb-0000-4000-8000-000000000002';
const audio = new TextEncoder().encode('immutable workshop audio fixture');
const audioSha = shaOf(audio);
const replacementManifestSha = 'c'.repeat(64);

async function fixture() {
  const f = securityDbFixture();
  const r2 = quotaFixture();
  open.push(f.sqlite, r2.sqlite);
  f.sqlite.exec(`INSERT INTO users(id,username,role,status) VALUES
    (2,'owner','user','normal'),(3,'other','user','normal');`);
  await ensureEditorSchema(f.db);

  const env = { ...f.env, SOUNDS: r2.bucket } as typeof f.env & { SOUNDS: typeof r2.bucket };
  const tokens = new Map<number, string>();
  for (const id of [2, 3]) tokens.set(id, await createSession(f.db, id));

  const request = (method: string, path: string, body?: unknown, userId: number | null = 2, raw = false) => {
    const headers = new Headers();
    if (userId !== null) headers.set('Cookie', `osl_session=${tokens.get(userId)}`);
    let payload: BodyInit | undefined;
    if (body !== undefined) {
      if (raw) payload = body as BodyInit;
      else {
        headers.set('Content-Type', 'application/json');
        payload = JSON.stringify(body);
      }
    }
    return new Request(`https://example.test${path}`, {
      method,
      headers,
      ...(payload === undefined ? {} : { body: payload }),
    });
  };

  const upload = async (bytes: Uint8Array) => {
    const sha = shaOf(bytes);
    const response = await apiWorkshopBlobPut(request('PUT', `/api/workshop/blobs/${sha}`, bytes, 2, true), env, sha);
    return { sha, response };
  };

  const insertProject = (id: string, userId: number, blobs: string[] = [audioSha]) => {
    f.sqlite.prepare(`INSERT INTO workshop_projects(id,user_id,name,manifest,blobs,size,created_at)
      VALUES(?,?,?,?,?,?,?)`).run(id, userId, `project-${userId}`, audioSha, JSON.stringify(blobs), 1, Date.now());
    for (const sha of blobs) {
      f.sqlite.prepare('INSERT INTO workshop_project_blobs(project_id,user_id,sha256) VALUES(?,?,?)').run(id, userId, sha);
    }
  };

  return { sqlite: f.sqlite, db: f.db, env, bucket: r2.bucket, objects: r2.objects, request, upload, insertProject };
}

describe('工坊私人工程路由鉴权', () => {
  it('匿名 create/list/get/delete 全部 401；暂停账号写操作 403，读取仍按现有 requireAuth 语义允许', async () => {
    const f = await fixture();
    f.insertProject(projectA, 2);

    expect((await apiWorkshopProjectCreate(f.request('POST', '/api/workshop/projects', {}, null), f.env)).status).toBe(401);
    expect((await apiWorkshopProjectsList(f.request('GET', '/api/workshop/projects', undefined, null), f.env)).status).toBe(401);
    expect((await apiWorkshopProjectGet(f.request('GET', `/api/workshop/projects/${projectA}`, undefined, null), f.env, projectA)).status).toBe(401);
    expect((await apiWorkshopProjectDelete(f.request('DELETE', `/api/workshop/projects/${projectA}`, undefined, null), f.env, projectA)).status).toBe(401);
    expect(f.sqlite.prepare('SELECT COUNT(*) AS n FROM workshop_projects').get()).toEqual({ n: 1 });

    f.sqlite.exec("UPDATE users SET status='suspended' WHERE id=2");
    expect((await apiWorkshopProjectCreate(f.request('POST', '/api/workshop/projects', {}), f.env)).status).toBe(403);
    expect((await apiWorkshopProjectDelete(f.request('DELETE', `/api/workshop/projects/${projectA}`), f.env, projectA)).status).toBe(403);
    expect(f.sqlite.prepare('SELECT COUNT(*) AS n FROM workshop_projects WHERE id=?').get(projectA)).toEqual({ n: 1 });

    // 暂停只禁止写（statusGuard）；工程列表/打开沿用 requireAuth，不会因暂停而丢失历史工程。
    expect((await apiWorkshopProjectsList(f.request('GET', '/api/workshop/projects'), f.env)).status).toBe(200);
    expect((await apiWorkshopProjectGet(f.request('GET', `/api/workshop/projects/${projectA}`), f.env, projectA)).status).toBe(200);
  });
});

describe('工坊私人工程参数校验', () => {
  it('缺字段、非法ID/SHA、重复或未包含 manifest 的 blobs 均 400，且不写工程行', async () => {
    const f = await fixture();
    const valid = { id: projectA, manifest: replacementManifestSha, blobs: [replacementManifestSha] };
    const cases: unknown[] = [
      {},
      { manifest: valid.manifest, blobs: valid.blobs },
      { id: valid.id, blobs: valid.blobs },
      { id: valid.id, manifest: valid.manifest },
      { ...valid, id: 'not-a-project-id' },
      { ...valid, manifest: 'A'.repeat(64) },
      { ...valid, manifest: 'g'.repeat(64) },
      { ...valid, blobs: [replacementManifestSha, replacementManifestSha] },
      { ...valid, blobs: [audioSha] },
    ];

    for (const body of cases) {
      const response = await apiWorkshopProjectCreate(f.request('POST', '/api/workshop/projects', body), f.env);
      expect(response.status, JSON.stringify(body)).toBe(400);
    }
    expect(f.sqlite.prepare('SELECT COUNT(*) AS n FROM workshop_projects').get()).toEqual({ n: 0 });
    expect(f.sqlite.prepare('SELECT COUNT(*) AS n FROM workshop_project_blobs').get()).toEqual({ n: 0 });
  });
});

describe('工坊私人工程归属隔离', () => {
  it('列表只含本人；他人 get/delete 返回 404；本人删除成功并移除行', async () => {
    const f = await fixture();
    f.insertProject(projectA, 2, [audioSha]);
    f.insertProject(projectB, 3, ['d'.repeat(64)]);

    const listA = await apiWorkshopProjectsList(f.request('GET', '/api/workshop/projects'), f.env);
    expect(listA.status).toBe(200);
    expect((await listA.json() as { projects: { id: string }[] }).projects.map((p) => p.id)).toEqual([projectA]);

    expect((await apiWorkshopProjectGet(f.request('GET', `/api/workshop/projects/${projectA}`, undefined, 3), f.env, projectA)).status).toBe(404);
    expect((await apiWorkshopProjectDelete(f.request('DELETE', `/api/workshop/projects/${projectA}`, undefined, 3), f.env, projectA)).status).toBe(404);
    expect(f.sqlite.prepare('SELECT COUNT(*) AS n FROM workshop_projects WHERE id=?').get(projectA)).toEqual({ n: 1 });

    const owned = await apiWorkshopProjectGet(f.request('GET', `/api/workshop/projects/${projectA}`), f.env, projectA);
    expect(owned.status).toBe(200);
    expect((await owned.json() as { project: { id: string }; blobs: string[] })).toMatchObject({
      project: { id: projectA },
      blobs: [audioSha],
    });

    expect((await apiWorkshopProjectDelete(f.request('DELETE', `/api/workshop/projects/${projectA}`), f.env, projectA)).status).toBe(200);
    expect(f.sqlite.prepare('SELECT COUNT(*) AS n FROM workshop_projects WHERE id=?').get(projectA)).toEqual({ n: 0 });
    expect(f.sqlite.prepare('SELECT COUNT(*) AS n FROM workshop_projects WHERE id=?').get(projectB)).toEqual({ n: 1 });
  });
});

describe('工坊私人工程成功保存', () => {
  it('真实上传 manifest+原音后创建 201、重复创建 unchanged、list/get 可见，删除释放工程与文件引用', async () => {
    const f = await fixture();
    const manifest = {
      kind: 'osl-workshop-project',
      version: 1,
      name: '测试工程',
      activeId: 'track-1',
      tracks: [{
        id: 'track-1',
        patch: DEFAULT_PATCH,
        note: 60,
        included: true,
        sample: { sha256: audioSha, name: 'source.wav' },
      }],
      assets: [{ sha256: audioSha, size: audio.length }],
    };
    const manifestBytes = new TextEncoder().encode(JSON.stringify(manifest));
    const audioUpload = await f.upload(audio);
    const manifestUpload = await f.upload(manifestBytes);
    expect(audioUpload.response.status).toBe(201);
    expect(manifestUpload.response.status).toBe(201);

    const body = { id: projectA, manifest: manifestUpload.sha, blobs: [audioSha, manifestUpload.sha] };
    const created = await apiWorkshopProjectCreate(f.request('POST', '/api/workshop/projects', body), f.env);
    expect(created.status).toBe(201);
    const createdBody = await created.json() as { project: { id: string; name: string; manifest: string; size: number } };
    expect(createdBody.project).toMatchObject({
      id: projectA,
      name: '测试工程',
      manifest: manifestUpload.sha,
      size: audio.length + manifestBytes.length,
    });
    expect(f.sqlite.prepare('SELECT COUNT(*) AS n FROM editor_blobs WHERE user_id=2').get()).toEqual({ n: 2 });
    expect(f.sqlite.prepare('SELECT COUNT(*) AS n FROM workshop_project_blobs WHERE project_id=?').get(projectA)).toEqual({ n: 2 });
    expect([...f.objects.keys()].filter((key) => key.startsWith('editor/2/objects/'))).toHaveLength(2);

    const retried = await apiWorkshopProjectCreate(f.request('POST', '/api/workshop/projects', body), f.env);
    expect(retried.status).toBe(200);
    expect((await retried.json() as { unchanged: boolean }).unchanged).toBe(true);

    const conflict = await apiWorkshopProjectCreate(
      f.request('POST', '/api/workshop/projects', { ...body, manifest: audioSha }),
      f.env,
    );
    expect(conflict.status).toBe(409);

    const list = await apiWorkshopProjectsList(f.request('GET', '/api/workshop/projects'), f.env);
    expect((await list.json() as { projects: { id: string }[] }).projects.map((p) => p.id)).toEqual([projectA]);
    const opened = await apiWorkshopProjectGet(f.request('GET', `/api/workshop/projects/${projectA}`), f.env, projectA);
    expect(opened.status).toBe(200);
    expect((await opened.json() as { project: { id: string }; blobs: string[] }).blobs).toEqual(body.blobs);
    expect((await apiWorkshopProjectGet(f.request('GET', `/api/workshop/projects/${projectA}`, undefined, 3), f.env, projectA)).status).toBe(404);

    const manifestDownload = await apiWorkshopBlobGet(
      f.request('GET', `/api/workshop/blobs/${manifestUpload.sha}`),
      f.env,
      manifestUpload.sha,
    );
    expect(manifestDownload.status).toBe(200);
    expect(new TextDecoder().decode(await manifestDownload.arrayBuffer())).toBe(new TextDecoder().decode(manifestBytes));

    expect((await apiWorkshopProjectDelete(f.request('DELETE', `/api/workshop/projects/${projectA}`), f.env, projectA)).status).toBe(200);
    expect(f.sqlite.prepare('SELECT COUNT(*) AS n FROM workshop_projects').get()).toEqual({ n: 0 });
    expect(f.sqlite.prepare('SELECT COUNT(*) AS n FROM workshop_project_blobs').get()).toEqual({ n: 0 });
    expect(f.sqlite.prepare('SELECT COUNT(*) AS n FROM editor_blobs WHERE user_id=2').get()).toEqual({ n: 0 });
    expect(f.sqlite.prepare('SELECT bytes FROM editor_usage WHERE user_id=2').get()).toEqual({ bytes: 0 });
    expect(f.objects.size).toBe(0);
  });
});

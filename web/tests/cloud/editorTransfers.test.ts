import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { quotaFixture } from './quotaFixture';
import { editorManifestBytes, editorManifestFixture } from './editorManifestFixture';
const auth = vi.hoisted(() => ({ user: { id:1,osu_id:101,username:'Sender',avatar:'sender.png',status:'normal' } as {id:number;osu_id:number;username:string;avatar:string;status:string}|null }));
vi.mock('../../cloud/src/guards',async original => {
  const guards = await original<typeof import('../../cloud/src/guards')>();
  const authenticated = async() => auth.user ? {user:auth.user} : {res:guards.json({error:'请先登录'},401)};
  return {...guards,requireAuth:authenticated,requireWriter:async()=>{
    const a=await authenticated();if('res' in a)return a;
    const deny=guards.statusGuard(a.user);return deny ? {res:deny} : a;
  }};

});
import { apiEditorBlobPut,apiEditorSaveCreate,apiEditorSaveDelete,ensureEditorSchema } from '../../cloud/src/editorSaves';
import { withEditorAccountLock,deleteRegisteredEditorBlobs,cleanupExpiredEditorBlobs } from '../../cloud/src/editorBlobReservations';
import { apiEditorRecipients,apiEditorTransferCreate,apiEditorTransfersList,apiEditorTransferAccept,
  apiEditorTransferBlobGet,apiEditorTransferRespond,cleanupExpiredEditorTransfers,EDITOR_TRANSFER_TTL_MS } from '../../cloud/src/editorTransfers';

const fixtures:ReturnType<typeof quotaFixture>[]=[];
function as(id:number) { auth.user={id,osu_id:id*101,username:id===1?'Sender':`Player${id}`,avatar:'',status:'normal'}; }
function fixture() {
  const f=quotaFixture();fixtures.push(f);
  f.sqlite.exec(`CREATE TABLE users(id INTEGER PRIMARY KEY,osu_id INTEGER UNIQUE,username TEXT,avatar TEXT,is_system_user INTEGER DEFAULT 0,status TEXT DEFAULT 'normal');
    INSERT INTO users(id,osu_id,username) VALUES(1,101,'Sender'),(2,202,'Player2'),(3,303,'Player3'),(4,404,'Player4'),(5,505,'Player5');
    UPDATE users SET status='banned' WHERE id=4;UPDATE users SET is_system_user=1 WHERE id=5;`);
  return f;
}
type Fixture=ReturnType<typeof fixture>;
const request=(body?:unknown)=>new Request('https://local.test',{method:'POST',body:JSON.stringify(body ?? {})});
const sha=async(bytes:Uint8Array)=>[...new Uint8Array(await crypto.subtle.digest('SHA-256',bytes))].map(b=>b.toString(16).padStart(2,'0')).join('');
async function upload(f:Fixture,text:string) {
  const bytes=editorManifestBytes(text);const hash=await sha(bytes);
  expect((await apiEditorBlobPut(new Request('https://local.test',{method:'PUT',body:bytes}),f.env,hash)).status).toBe(201);
  return hash;
}
async function cloudSave(f:Fixture,manifest:string,blobs=[manifest],fileKey='source') {
  const r=await apiEditorSaveCreate(request({fileKey,name:'原始历史版本',manifest,blobs}),f.env);
  expect(r.status).toBe(201);return (await r.json()).save as {id:string};
}
async function send(f:Fixture,saveId:string,recipientOsuId=202) {
  const r=await apiEditorTransferCreate(request({saveId,recipientOsuId}),f.env);
  expect(r.status).toBe(201);return (await r.json()).transfer as {id:string;createdAt:number;expiresAt:number};
}
afterEach(()=>{vi.restoreAllMocks();as(1);fixtures.splice(0).forEach(f=>f.sqlite.close());});

describe('编辑器发送的权限／快照／配额与生命周期',()=>{
  it.each(['reject', 'expired accept', 'cron'] as const)('releases the sender lock before R2 deletion on %s', async action => {
    const f = fixture();
    const saved = await cloudSave(f, await upload(f, 'source'));
    const transfer = await send(f, saved.id);
    await apiEditorSaveDelete(request(), f.env, saved.id);
    as(2);
    const locks: unknown[] = [];
    const remove = f.bucket.delete.getMockImplementation()!;
    f.bucket.delete.mockImplementation(async keys => {
      locks.push(f.sqlite.prepare('SELECT 1 FROM editor_account_locks WHERE user_id=1').get());
      return remove(keys);
    });
    if (action === 'reject') {
      expect((await apiEditorTransferRespond(request(), f.env, transfer.id, 'reject')).status).toBe(200);
    } else {
      f.sqlite.prepare('UPDATE editor_transfers SET expires_at=0 WHERE id=?').run(transfer.id);
      if (action === 'cron') await cleanupExpiredEditorTransfers(f.env);
      else expect((await apiEditorTransferAccept(request(), f.env, transfer.id)).status).toBe(410);
    }
    expect(locks).toEqual([undefined]);
    expect(f.objects.size).toBe(0);
  });

  it('发送前重新校验旧云存快照；无效难度关联不进入收件箱，也不发布pin',async()=>{
    const f=fixture();const hash=await upload(f,'source');const saved=await cloudSave(f,hash);
    const bad=editorManifestFixture('old-invalid');bad.difficulties=[{id:'orphan',sha:hash}];
    const bytes=new TextEncoder().encode(JSON.stringify(bad));const badSha=await sha(bytes);
    expect((await apiEditorBlobPut(new Request('https://local.test',{method:'PUT',body:bytes}),f.env,badSha)).status).toBe(201);
    f.sqlite.prepare('UPDATE editor_saves SET manifest=?,blobs=? WHERE id=?').run(badSha,JSON.stringify([badSha,hash]),saved.id);
    expect((await apiEditorTransferCreate(request({saveId:saved.id,recipientOsuId:202}),f.env)).status).toBe(400);
    expect(f.sqlite.prepare('SELECT COUNT(*) AS n FROM editor_transfers').get()).toMatchObject({n:0});
    expect(f.sqlite.prepare('SELECT COUNT(*) AS n FROM editor_transfer_blobs').get()).toMatchObject({n:0});
  });
  it('旧版本的累计预算在重复发送unchanged之前检查，不新增或续期原快照',async()=>{
    const f=fixture();const hash=await upload(f,'source');const saved=await cloudSave(f,hash);const sent=await send(f,saved.id);
    const bad=editorManifestFixture('old-over-budget');bad.extraFiles=Array.from({length:22},(_,i)=>({filename:`asset-${i}`,sha:hash}));
    const bytes=new TextEncoder().encode(JSON.stringify(bad));const badSha=await sha(bytes);
    expect((await apiEditorBlobPut(new Request('https://local.test',{method:'PUT',body:bytes}),f.env,badSha)).status).toBe(201);
    f.sqlite.prepare('UPDATE editor_blobs SET size=? WHERE sha256=?').run(50*1024*1024,hash);
    f.sqlite.prepare('UPDATE editor_saves SET manifest=?,blobs=? WHERE id=?').run(badSha,JSON.stringify([badSha,hash]),saved.id);
    f.sqlite.prepare('UPDATE editor_transfers SET manifest=? WHERE id=?').run(badSha,sent.id);
    expect((await apiEditorTransferCreate(request({saveId:saved.id,recipientOsuId:202}),f.env)).status).toBe(413);
    expect(f.sqlite.prepare('SELECT COUNT(*) AS n FROM editor_transfers').get()).toMatchObject({n:1});
    expect(f.sqlite.prepare('SELECT expires_at FROM editor_transfers').get()).toMatchObject({expires_at:sent.expiresAt});
    expect(f.sqlite.prepare('SELECT COUNT(*) AS n FROM editor_transfer_blobs').get()).toMatchObject({n:1});
  });
  it('数字仅osu ID；名字大小写不敏感，LIKE字符按字面，排除本人、系统与被封禁玩家',async()=>{
    const f=fixture();
    const lookup=async(q:string)=>(await(await apiEditorRecipients(new Request(`https://local.test?q=${encodeURIComponent(q)}`),f.env)).json()).users;
    expect(await lookup('202')).toMatchObject([{osuId:202,username:'Player2'}]);
    expect(await lookup('2')).toEqual([]);expect(await lookup('pLaYeR')).toHaveLength(2);
    expect(await lookup('Sender')).toEqual([]);expect(await lookup('%')).toEqual([]);
    expect(await lookup('404')).toEqual([]);expect(await lookup('505')).toEqual([]);expect(await lookup('')).toEqual([]);
  });
  it('不登录／封禁写操作受守卫限制，伪造保存／收件人／参数不能发送',async()=>{
    const f=fixture();auth.user=null;
    expect((await apiEditorTransferCreate(request(),f.env)).status).toBe(401);
    expect((await apiEditorTransfersList(request(),f.env)).status).toBe(401);
    as(1);auth.user!.status='banned';expect((await apiEditorTransferCreate(request(),f.env)).status).toBe(403);as(1);
    expect((await apiEditorTransferCreate(request({saveId:'../x',recipientOsuId:202}),f.env)).status).toBe(400);
    const hash=await upload(f,'source');const saved=await cloudSave(f,hash);
    for(const recipientOsuId of [101,404,505,999])expect((await apiEditorTransferCreate(request({saveId:saved.id,recipientOsuId}),f.env)).status).toBe(404);
    as(3);expect((await apiEditorTransferCreate(request({saveId:saved.id,recipientOsuId:202}),f.env)).status).toBe(404);
  });
  it('只增D1快照和pin；七天固定；重复发送同快照不重复占容量／发弹窗',async()=>{
    const f=fixture();const hash=await upload(f,'source');const saved=await cloudSave(f,hash);
    const puts=f.bucket.put.mock.calls.length;const before=f.sqlite.prepare('SELECT bytes FROM editor_usage WHERE user_id=1').get();
    const transfer=await send(f,saved.id);expect(transfer.expiresAt-transfer.createdAt).toBe(EDITOR_TRANSFER_TTL_MS);
    const duplicate=await apiEditorTransferCreate(request({saveId:saved.id,recipientOsuId:202}),f.env);
    expect(duplicate.status).toBe(200);expect((await duplicate.json()).transfer.id).toBe(transfer.id);
    expect(f.bucket.put.mock.calls).toHaveLength(puts);expect(f.sqlite.prepare('SELECT bytes FROM editor_usage WHERE user_id=1').get()).toEqual(before);
    expect(f.sqlite.prepare('SELECT COUNT(*) AS n FROM editor_transfers').get()).toMatchObject({n:1});
    expect(f.sqlite.prepare('SELECT 1 FROM editor_usage WHERE user_id=2').get()).toBeUndefined();
  });
  it('pending不授权；accept后只读快照SHA，第三人／发送人仍404，删源不会破坏快照',async()=>{
    const f=fixture();const hash=await upload(f,'source');const unrelated=await upload(f,'not-sent');const saved=await cloudSave(f,hash);const t=await send(f,saved.id);
    as(2);expect((await apiEditorTransferBlobGet(request(),f.env,t.id,hash)).status).toBe(404);
    expect((await apiEditorTransferRespond(request(),f.env,t.id,'complete')).status).toBe(409);
    as(3);expect((await apiEditorTransferAccept(request(),f.env,t.id)).status).toBe(404);
    as(1);expect((await apiEditorTransferAccept(request(),f.env,t.id)).status).toBe(404);
    expect((await apiEditorSaveDelete(request(),f.env,saved.id)).status).toBe(200);expect(f.objects.size).toBe(2);
    as(2);const received=await apiEditorTransferAccept(request(),f.env,t.id);expect(received.status).toBe(200);
    const detail=await received.json();expect(detail.save.manifest).toBe(hash);expect(detail.transfer.expiresAt).toBe(t.expiresAt);
    expect((await apiEditorTransferAccept(request(),f.env,t.id)).status).toBe(200);
    const blob=await apiEditorTransferBlobGet(request(),f.env,t.id,hash);expect((await blob.json()).project.name).toBe('source');
    expect(blob.headers.get('Cache-Control')).toBe('private, no-store');expect(blob.headers.get('Content-Security-Policy')).toContain('sandbox');
    expect((await apiEditorTransferBlobGet(request(),f.env,t.id,unrelated)).status).toBe(404);
    as(3);expect((await apiEditorTransferBlobGet(request(),f.env,t.id,hash)).status).toBe(404);
  });
  it('完成／拒绝幂等并撤销读取，最后pin释放才回收删除源的文件',async()=>{
    const f=fixture();const hash=await upload(f,'source');const saved=await cloudSave(f,hash);const t=await send(f,saved.id);
    await apiEditorSaveDelete(request(),f.env,saved.id);as(2);await apiEditorTransferAccept(request(),f.env,t.id);
    expect((await apiEditorTransferRespond(request(),f.env,t.id,'complete')).status).toBe(200);
    expect((await apiEditorTransferRespond(request(),f.env,t.id,'complete')).status).toBe(200);
    expect(f.objects.size).toBe(0);expect(f.sqlite.prepare('SELECT bytes FROM editor_usage WHERE user_id=1').get()).toMatchObject({bytes:0});
    expect((await apiEditorTransferBlobGet(request(),f.env,t.id,hash)).status).toBe(404);
    expect((await(await apiEditorTransfersList(request(),f.env)).json()).transfers).toEqual([]);
    as(1);const nextHash=await upload(f,'second');const next=await cloudSave(f,nextHash);const rejected=await send(f,next.id);as(2);
    expect((await apiEditorTransferRespond(request(),f.env,rejected.id,'reject')).status).toBe(200);
    expect((await apiEditorTransferRespond(request(),f.env,rejected.id,'reject')).status).toBe(200);expect(f.objects.size).toBe(1);
  });
  it('过期立即撤授权，定时清理释放pin；R2失败不释放容量，下一轮重试成功',async()=>{
    const f=fixture();const hash=await upload(f,'source');const saved=await cloudSave(f,hash);const t=await send(f,saved.id);
    await apiEditorSaveDelete(request(),f.env,saved.id);as(2);await apiEditorTransferAccept(request(),f.env,t.id);
    f.sqlite.prepare('UPDATE editor_transfers SET expires_at=0 WHERE id=?').run(t.id);
    expect((await apiEditorTransferBlobGet(request(),f.env,t.id,hash)).status).toBe(404);
    expect((await(await apiEditorTransfersList(request(),f.env)).json()).transfers).toEqual([]);
    f.failDelete(true);vi.spyOn(console,'error').mockImplementation(()=>{});await cleanupExpiredEditorTransfers(f.env);
    expect(f.sqlite.prepare('SELECT bytes FROM editor_usage WHERE user_id=1').get()).toMatchObject({bytes:editorManifestBytes('source').length});expect(f.objects.size).toBe(1);
    f.failDelete(false);await cleanupExpiredEditorBlobs(f.env);expect(f.objects.size).toBe(0);
  });
  it.each(['complete','reject','expired'] as const)('%s的多blob首项R2故障保留整组待办；下轮清理全部独占文件、保留其他保存引用',async(action)=>{
    const f=fixture();const blobs=[];
    for(const content of ['manifest','audio','background','shared'])blobs.push(await upload(f,content));
    const saved=await cloudSave(f,blobs[0],blobs);await cloudSave(f,blobs[3],[blobs[3]],'keep-shared');const t=await send(f,saved.id);
    await apiEditorSaveDelete(request(),f.env,saved.id);as(2);
    if(action==='complete')await apiEditorTransferAccept(request(),f.env,t.id);
    f.failDelete(true);vi.spyOn(console,'error').mockImplementation(()=>{});
    if(action==='expired') {
      f.sqlite.prepare('UPDATE editor_transfers SET expires_at=0 WHERE id=?').run(t.id);await cleanupExpiredEditorTransfers(f.env);
    } else expect((await apiEditorTransferRespond(request(),f.env,t.id,action)).status).toBe(500);
    expect(f.sqlite.prepare('SELECT COUNT(*) AS n FROM editor_transfer_blobs').get()).toMatchObject({n:0});
    expect(f.sqlite.prepare('SELECT COUNT(*) AS n FROM editor_blob_deletions').get()).toMatchObject({n:3});
    expect(f.objects.size).toBe(4);
    f.failDelete(false);await cleanupExpiredEditorTransfers(f.env);await cleanupExpiredEditorBlobs(f.env);
    expect(f.sqlite.prepare('SELECT COUNT(*) AS n FROM editor_blob_deletions').get()).toMatchObject({n:0});
    expect(f.sqlite.prepare('SELECT COUNT(*) AS n FROM editor_blobs').get()).toMatchObject({n:1});expect(f.objects.size).toBe(1);
    expect(f.sqlite.prepare('SELECT sha256 FROM editor_blobs').get()).toMatchObject({sha256:blobs[3]});
    expect(f.sqlite.prepare('SELECT bytes FROM editor_usage WHERE user_id=1').get()).toMatchObject({bytes:editorManifestBytes('shared').length});
  });
  it('D1登记待办故障回滚终态和撤pin，恢复后仍可接收／清理',async()=>{
    const f=fixture();const hash=await upload(f,'source');const saved=await cloudSave(f,hash);const t=await send(f,saved.id);
    await apiEditorSaveDelete(request(),f.env,saved.id);as(2);
    const prepare=f.db.prepare.bind(f.db);let injected=false;
    const spy=vi.spyOn(f.db,'prepare').mockImplementation(sql=>{
      const stmt=prepare(sql);
      if(!injected && sql.startsWith('INSERT INTO editor_blob_deletions')) {
        injected=true;const broken={...stmt,bind(...values:unknown[]){stmt.bind(...values);return broken;},async run(){throw new Error('injected D1 failure');}};
        return broken;
      }
      return stmt;
    });
    vi.spyOn(console,'error').mockImplementation(()=>{});
    expect((await apiEditorTransferRespond(request(),f.env,t.id,'reject')).status).toBe(500);
    expect(f.sqlite.prepare('SELECT status FROM editor_transfers').get()).toMatchObject({status:'pending'});
    expect(f.sqlite.prepare('SELECT COUNT(*) AS n FROM editor_transfer_blobs').get()).toMatchObject({n:1});expect(f.objects.size).toBe(1);
    spy.mockRestore();expect((await apiEditorTransferRespond(request(),f.env,t.id,'reject')).status).toBe(200);expect(f.objects.size).toBe(0);
  });
  it('原子删除门禁阻止GC误删被pin的SHA；收件者身份复用也不能读取旧快照',async()=>{
    const f=fixture();const hash=await upload(f,'source');const saved=await cloudSave(f,hash);const t=await send(f,saved.id);
    await withEditorAccountLock(f.env,1,(check,token)=>deleteRegisteredEditorBlobs(f.env,1,[hash],check,token));expect(f.objects.size).toBe(1);
    as(2);auth.user!.osu_id=999;expect((await apiEditorTransferAccept(request(),f.env,t.id)).status).toBe(404);
    expect((await(await apiEditorTransfersList(request(),f.env)).json()).transfers).toEqual([]);
  });
  it('自动淘汰20版后，已发出的历史版本清单仍保持原样可接收',async()=>{
    const f=fixture();const original=await upload(f,'original-history');const saved=await cloudSave(f,original);const t=await send(f,saved.id);
    for(let i=0;i<20;i++) { const next=await upload(f,`history-${i}`);await cloudSave(f,next); }
    expect(f.sqlite.prepare('SELECT 1 FROM editor_saves WHERE id=?').get(saved.id)).toBeUndefined();
    expect(f.sqlite.prepare('SELECT 1 FROM editor_blobs WHERE user_id=1 AND sha256=?').get(original)).toBeTruthy();
    as(2);const received=await(await apiEditorTransferAccept(request(),f.env,t.id)).json();expect(received.save.manifest).toBe(original);
    expect((await(await apiEditorTransferBlobGet(request(),f.env,t.id,original)).json()).project.name).toBe('original-history');
  });
  it('收件箱100项上限在发布快照的同一SQL检查，失败不残留pin',async()=>{
    const f=fixture();const hash=await upload(f,'source');const saved=await cloudSave(f,hash);const t=await send(f,saved.id);
    for(let i=0;i<99;i++)f.sqlite.prepare(`INSERT INTO editor_transfers
      SELECT ?,?,recipient_id,recipient_osu_id,sender_osu_id,sender_username,sender_avatar,source_save_id,file_key,name,manifest,blobs,size,created_at,expires_at,status,settled_at
      FROM editor_transfers WHERE id=?`).run(crypto.randomUUID(),1000+i,t.id);
    const next=await upload(f,'new-source');const another=await cloudSave(f,next);
    expect((await apiEditorTransferCreate(request({saveId:another.id,recipientOsuId:202}),f.env)).status).toBe(409);
    expect(f.sqlite.prepare('SELECT COUNT(*) AS n FROM editor_transfer_blobs').get()).toMatchObject({n:1});
  });
  it('迁移幂等且过期／收件查询、pin检查走索引，超大请求有界拒绝',async()=>{
    const f=fixture();await ensureEditorSchema(f.env.DB);
    const sql=readFileSync(new URL('../../cloud/migrations/0012_editor_transfers.sql',import.meta.url),'utf8');f.sqlite.exec(sql);f.sqlite.exec(sql);
    const plan=f.sqlite.prepare("EXPLAIN QUERY PLAN SELECT id FROM editor_transfers WHERE status IN ('pending','accepted') AND expires_at<=? ORDER BY expires_at LIMIT 20").all(Date.now()) as {detail:string}[];
    expect(plan.map(r=>r.detail).join('\n')).toContain('idx_editor_transfers_expiry');
    const large=new Request('https://local.test',{method:'POST',body:'x'.repeat(4097)});expect((await apiEditorTransferCreate(large,f.env)).status).toBe(413);
  });
});

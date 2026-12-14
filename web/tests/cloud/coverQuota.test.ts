import { afterEach, beforeEach, expect, it, vi } from 'vitest';
const deps = vi.hoisted(() => ({ reserve: vi.fn(), assert: vi.fn(async () => {}), finish: vi.fn(async () => {}), rollback: vi.fn(async () => {}) }));
vi.mock('../../cloud/src/guards', async original => ({ ...await original<typeof import('../../cloud/src/guards')>(), requireWriter: async () => ({user:{id:3,role:'user'}}) }));
vi.mock('../../cloud/src/quota', async original => ({ ...await original<typeof import('../../cloud/src/quota')>(), invalidateUserStorage:vi.fn(async()=>{}), withUserStorageInvalidation: async (_env:unknown,_id:unknown,work:()=>Promise<unknown>) => work() }));
vi.mock('../../cloud/src/scanUploadSessions', async original => ({ ...await original<typeof import('../../cloud/src/scanUploadSessions')>(), reservePersistentWrite:deps.reserve,assertPersistentWrite:deps.assert,finishPersistentWrite:deps.finish,rollbackPersistentWrite:deps.rollback }));
vi.mock('../../cloud/src/archiveReader', () => ({openArchive:vi.fn()}));
import { apiCoverPost } from '../../cloud/src/libraries';
import { securityDbFixture } from './securityDbFixture';
import type { Env } from '../../cloud/src/env';
function request(){ const form=new FormData();form.set('cover',new File([new Uint8Array([0x89,0x50,0x4e,0x47,1])],'cover.png'));return new Request('https://local.test/api/libraries/1/cover',{method:'POST',body:form}); }
const fixtures:ReturnType<typeof securityDbFixture>[]=[];
afterEach(()=>fixtures.splice(0).forEach(f=>f.sqlite.close()));
function fixture(){
 const f=securityDbFixture();fixtures.push(f);f.sqlite.exec("INSERT INTO users(id,username) VALUES(3,'owner');INSERT INTO libraries(id,owner_id,cover_image) VALUES(1,3,'cover.png')");
 const bucket={put:vi.fn(async(key:string)=>{ void key; }),delete:vi.fn(async(key:string)=>{ void key; })};
 return {bucket,sqlite:f.sqlite,env:{...f.env,SOUNDS:bucket} as unknown as Env};
}
beforeEach(()=>{vi.clearAllMocks();deps.reserve.mockReset();deps.reserve.mockResolvedValue({token:'r',userId:3});});
it('封面也受账号容量预留控制，超额时不写新封面或删除旧封面',async()=>{
 const f=fixture();deps.reserve.mockRejectedValue(Object.assign(new Error('quota'),{status:413}));expect((await apiCoverPost(request(),f.env,'1')).status).toBe(413);
 expect(deps.reserve).toHaveBeenCalledWith(f.env,{id:3,role:'user'},5);expect(f.bucket.put).not.toHaveBeenCalled();expect(f.bucket.delete).not.toHaveBeenCalled();
});
it.each([false, 'database-failure'] as const)('切换指针失败%s不覆盖同格式旧字节，候选清理与预留结算可重试',async failure=>{
 const f=fixture();if(failure===false)f.bucket.put.mockImplementationOnce(async()=>{f.sqlite.exec("UPDATE libraries SET cover_image='different.png'");});
 else f.sqlite.exec("CREATE TRIGGER reject_cover BEFORE UPDATE OF cover_image ON libraries BEGIN SELECT RAISE(ABORT,'simulated commit failure'); END;");

 expect((await apiCoverPost(request(),f.env,'1')).status).toBe(failure===false?409:500);
 expect(f.bucket.put.mock.calls[0][0]).toMatch(/^community\/1\/cover-[0-9a-f-]{36}\.png$/);
 expect(f.bucket.delete).not.toHaveBeenCalledWith('community/1/cover.png');expect(f.bucket.delete).toHaveBeenCalledWith(f.bucket.put.mock.calls[0][0]);expect(deps.rollback).toHaveBeenCalledOnce();
});
it('写入新封面成功后才清理另一格式并结算；写失败保留旧封面并回收预留',async()=>{
 const f=fixture();expect((await apiCoverPost(request(),f.env,'1')).status).toBe(200);expect(deps.finish).toHaveBeenCalledOnce();
 expect(f.bucket.put.mock.invocationCallOrder[0]).toBeLessThan(f.bucket.delete.mock.invocationCallOrder[0]);
 f.bucket.put.mockRejectedValueOnce(new Error('R2 failed'));f.bucket.delete.mockClear();expect((await apiCoverPost(request(),f.env,'1')).status).toBe(500);expect(f.bucket.delete).not.toHaveBeenCalledWith('community/1/cover.png');expect(deps.rollback).toHaveBeenCalledOnce();
});

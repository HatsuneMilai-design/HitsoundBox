import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it, expect } from 'vitest';
import {readBackupSnapshot} from '../../cloud/src/backupSnapshot';
const binding=(db:DatabaseSync,beforeSnapshot?:()=>void)=>({
  prepare:(q:string)=>{
    let args:SQLInputValue[]=[];
    const stmt={bind:(...a:SQLInputValue[])=>{args=a;return stmt;},all:async()=>({results:db.prepare(q).all(...args)})};
    return stmt;
  },
  batch:async(stmts:{all:()=>Promise<unknown>}[])=>{
    db.exec('BEGIN');try{const rows=[];for(const s of stmts){rows.push(await s.all());if(stmts.length===3&&rows.length===1)beforeSnapshot?.();}db.exec('COMMIT');return rows;}
    catch(e){db.exec('ROLLBACK');throw e;}
  },
}) as unknown as D1Database;
const read=(db:DatabaseSync,tables:string[])=>readBackupSnapshot(binding(db),tables,500000,32*1024*1024,v=>v);
const contents=(s:Awaited<ReturnType<typeof read>>,table:string)=>JSON.parse(new TextDecoder().decode(s.files['meta/'+table+'.json']));
describe('网站备份的一致性和在线恢复预算',()=>{
  it('预检后才开始删库也会在实际 D1 读取事务中被发现，拒绝导出',async()=>{
    const db=new DatabaseSync(':memory:');
    try{
      db.exec('CREATE TABLE libraries(id INTEGER PRIMARY KEY,initializing INTEGER DEFAULT 0);INSERT INTO libraries VALUES(1,0)');
      const base=binding(db);let batches=0;
      const wrapped={prepare:(q:string)=>base.prepare(q),batch:(stmts:D1PreparedStatement[])=>{
        if(++batches===2)db.exec('UPDATE libraries SET initializing=2 WHERE id=1');
        return base.batch(stmts);
      }} as D1Database;
      await expect(readBackupSnapshot(wrapped,['libraries'],500000,32*1024*1024,v=>v)).rejects.toMatchObject({status:409});
    }finally{db.close();}
  });
  it.each(['staging','maintenance','failed'])('拒绝导出尚未稳定的版本 %s，待审版本可备份',async state=>{
    const db=new DatabaseSync(':memory:');try{
      db.exec('CREATE TABLE library_revisions(state TEXT)');db.prepare('INSERT INTO library_revisions VALUES(?)').run(state);
      await expect(read(db,['library_revisions'])).rejects.toMatchObject({status:409});
      db.exec("UPDATE library_revisions SET state='pending'");expect((await read(db,['library_revisions'])).counts).toEqual({library_revisions:1});
    }finally{db.close();}
  });
  it('读取父表时另一连接提交父子两行，导出两表仍是同一时间点',async()=>{
    const dir=mkdtempSync(join(tmpdir(),'hsb-backup-')),path=join(dir,'state.db');
    const primary=new DatabaseSync(path),writer=new DatabaseSync(path);
    try{
      primary.exec("PRAGMA journal_mode=WAL;CREATE TABLE libraries(id INTEGER);CREATE TABLE library_files(library_id INTEGER);INSERT INTO libraries VALUES(1);INSERT INTO library_files VALUES(1)");
      let changed=false;
      const session=binding(primary,()=>{if(!changed){changed=true;writer.exec('BEGIN;INSERT INTO libraries VALUES(2);INSERT INTO library_files VALUES(2);COMMIT');}});
      const snapshot=await readBackupSnapshot(session,['libraries','library_files'],500000,32*1024*1024,v=>v);
      expect(changed).toBe(true);
      expect(contents(snapshot,'libraries')).toEqual([{id:1}]);expect(contents(snapshot,'library_files')).toEqual([{library_id:1}]);
      expect((await read(primary,['libraries','library_files'])).counts).toEqual({libraries:2,library_files:2});
    }finally{writer.close();primary.close();rmSync(dir,{recursive:true,force:true});}
  });
  it('验证接近 2 万行、用户总量 1 MiB、普通单行 512 KiB 和单表行数边界',async()=>{
    const db=new DatabaseSync(':memory:');
    try {
      db.exec(`CREATE TABLE users(id INTEGER PRIMARY KEY,osu_id INTEGER,username TEXT);CREATE TABLE comments(id INTEGER PRIMARY KEY,body TEXT);
        INSERT INTO users VALUES(1,100,'owner');WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<20000)
        INSERT INTO comments SELECT i,'合成评论 ' || i FROM n`);
      const result=await read(db,['users','comments']);
      expect(contents(result,'comments')).toHaveLength(20000);expect(result.counts).toEqual({comments:20000,users:1});
      db.exec("INSERT INTO comments VALUES(20001,'next')");
      await expect(read(db,['users','comments'])).rejects.toMatchObject({status:413});
      db.exec("DELETE FROM comments; INSERT INTO comments VALUES(1,printf('%.*c',524288,'x'))");
      await expect(read(db,['comments'])).rejects.toMatchObject({status:413});
      db.exec(`WITH RECURSIVE n(i) AS (VALUES(2) UNION ALL SELECT i+1 FROM n WHERE i<1600)
        INSERT INTO users SELECT i,i+100,printf('%.*c',800,'u') FROM n`);
      await expect(read(db,['users'])).rejects.toMatchObject({status:413});
    }finally{db.close();}
  });
});

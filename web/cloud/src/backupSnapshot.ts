/** All exported rows and their schemas are read together in one D1 transaction. */
const identifier = /^[a-z_][a-z0-9_]*$/i;
const fail = (status:number,message:string) => Object.assign(new Error(message),{status});
const offline = '数据超过网页备份恢复预算，请使用离线备份或迁移';
export const BACKUP_MAX_ROW_BYTES=512*1024;
export const BACKUP_MAX_USER_BYTES=1024*1024;
export function userRestorePayload(rows:Record<string,unknown>[],cols:string[],scalar:(v:unknown)=>unknown){
  const identities=JSON.stringify(rows.map(r=>({id:r.id,osu_id:r.osu_id})));
  const records=JSON.stringify(rows.map(r=>Object.fromEntries(cols.map(col=>[col,scalar(r[col])]))));
  const enc=new TextEncoder();
  if(enc.encode(identities).length+enc.encode(records).length>BACKUP_MAX_USER_BYTES) throw fail(413,'备份用户数据超过1 MiB原子恢复预算，请使用离线迁移；未修改数据');
  return {identities,records};
}

export async function readBackupSnapshot(db:D1Database,allowed:string[],maxRows:number,maxBytes:number,scalar:(v:unknown)=>unknown) {
  const requested=JSON.stringify(allowed);
  // Column discovery has no business data. Re-read the same schema description inside the actual snapshot.
  const schema=`SELECT m.name AS t,p.name AS c,p.cid AS pos FROM sqlite_schema m JOIN pragma_table_info(m.name) p
    WHERE m.type='table' AND m.name IN (SELECT value FROM json_each(?)) ORDER BY m.name,p.cid`;
  const columns=(await db.prepare(schema).bind(requested).all<{t:string;c:string;pos:number}>()).results;
  const schemaKey=JSON.stringify(columns.map(r=>[r.t,r.c]));
  const tables=new Map<string,string[]>();
  for(const {t,c} of columns){
    if(!allowed.includes(t)||!identifier.test(t)||!identifier.test(c))throw fail(422,'备份表结构不支持，请使用离线备份');
    if(!tables.has(t))tables.set(t,[]);tables.get(t)!.push(c);
  }
  if(!tables.size)throw fail(422,'没有可导出的元数据表');
  const specs=[...tables].map(([t,cols])=>{
    const unstable=t==='libraries' && cols.includes('initializing') ? 'initializing IS NOT 0' :
      t==='library_revisions' && cols.includes('state') ? "state IN ('staging','maintenance','failed')" : null;
    const sql=`SELECT json_object(${cols.map(c=>`'${c}',"${c}"`).join(',')}) AS j${unstable?',('+unstable+') AS in_flight':''} FROM "${t}" LIMIT 20001`;
    const totals=`SELECT count(*) AS n,coalesce(sum(length(CAST(j AS BLOB))+1),0)+2 AS b,coalesce(max(length(CAST(j AS BLOB))+1),0) AS largest,
      ${unstable?'COALESCE(MAX(in_flight),0)':'0'} AS unstable FROM q`;
    return {t,cols,sql,totals};
  });
  type Stats={n:number;b:number;largest:number;unstable:number};
  type Part=Stats&{j:string|null};
  for(let attempt=0;attempt<2;attempt++){
    // Preflight assigns a safe output allowance to each table. Actual data and schema are then read
    // in ONE D1 transaction. A growing table cannot inflate the result beyond its allowance.
    const probes=await db.batch<Stats>(specs.map(s=>db.prepare(`WITH q AS (${s.sql}) ${s.totals}`)));
    const stats=probes.map(result=>result.results[0]);
    if(stats.some(s=>s.n>20000||s.largest>BACKUP_MAX_ROW_BYTES)||stats.reduce((a,s)=>a+s.b,0)>maxBytes||stats.reduce((a,s)=>a+s.n,0)>maxRows) throw fail(413,offline);
    const [current,...snapshot]=await db.batch<Part>([
      db.prepare(schema).bind(requested),
      ...specs.map((s,i)=>db.prepare(`WITH q AS NOT MATERIALIZED (${s.sql}), s AS MATERIALIZED (${s.totals})
        SELECT n,b,largest,unstable,NULL AS j FROM s UNION ALL SELECT NULL,NULL,NULL,NULL,group_concat(j) FROM (
          SELECT j,sum(length(CAST(j AS BLOB))+1) OVER(ROWS UNBOUNDED PRECEDING) AS bytes FROM q
          WHERE (SELECT n<=? AND b<=? AND largest<=? AND unstable=0 FROM s)) GROUP BY CAST(bytes/262144 AS INTEGER)`)
        .bind(stats[i].n,stats[i].b,BACKUP_MAX_ROW_BYTES)),
    ]);
    const currentShape=current.results as unknown as {t:string;c:string}[];
    if(JSON.stringify(currentShape.map(r=>[r.t,r.c]))!==schemaKey)throw fail(409,'备份期间表结构发生变化，请重试');
    if(snapshot.some(r=>r.results[0].unstable))throw fail(409,'有音效库正在创建、写入或回收，请等待操作完成后再备份');
    if(snapshot.some((r,i)=>r.results[0].n>stats[i].n||r.results[0].b>stats[i].b||r.results[0].largest>BACKUP_MAX_ROW_BYTES))continue;
    const files:Record<string,Uint8Array>={},counts:Record<string,number>={},enc=new TextEncoder();
    for(let i=0;i<specs.length;i++){
      const {t,cols}=specs[i], rows=snapshot[i].results;
      const value='['+rows.slice(1).map(r=>r.j).join(',')+']';
      if(t==='users'){
        if(!rows[0].n)throw fail(422,'没有可恢复的用户身份，请使用离线备份');
        userRestorePayload(JSON.parse(value),cols,scalar);
      }
      files['meta/'+t+'.json']=enc.encode(value); counts[t]=rows[0].n;
    }
    return {files,counts};
  }
  throw fail(409,'备份期间数据持续增长，请重试或使用离线备份');
}

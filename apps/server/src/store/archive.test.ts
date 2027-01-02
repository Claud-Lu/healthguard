import { describe, expect, it } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { createMemoryStore, createPostgresStore } from './index';
for(const mode of ['memory','postgres']) for(const type of ['error','http'] as const) describe(mode+' '+type+' archive records',()=>{
 it('saves notes atomically, survives restart and counts only newly accepted occurrences after archive',async()=>{
  const db=mode==='postgres'?new PGlite():null;
  const query=async(sql:string,params:unknown[]=[])=>{if(!params.length){const rows=await db!.exec(sql),r=rows[rows.length-1];return {rows:r?.rows??[],rowCount:r?.affectedRows??0};}const r=await db!.query(sql,params);return {rows:r.rows,rowCount:r.affectedRows};};
  const pool={query,connect:async()=>({query,release(){}})};
  try{
   let store=db?await createPostgresStore({pool:pool as never}):createMemoryStore();
   if(db){await db.exec('ALTER TABLE issues DROP COLUMN IF EXISTS archive_record');store=await createPostgresStore({pool:pool as never});}
   const base={eventId:'one',appKey:'example',type:'error' as const,errorType:'js' as const,fingerprint:'a',message:'Example',timestamp:1,platform:'web' as const,sessionId:'s',anonymousId:'a',sdkVersion:'test',breadcrumbs:[]};
   const event=type==='error'?base:{...base,type:'http' as const,method:'GET',url:'https://api.example.com/request',success:false,duration:10};
   await store.ingestEvents([event]);
   const id=(await store.listIssues({appKey:'example'}))[0].id;
   expect(await store.archiveIssue(id,100,'Server fixed')).toMatchObject({status:'archived',archiveRecord:{note:'Server fixed',archivedAt:100}});
   expect((await store.archiveIssue(id,200,'Duplicate'))?.archiveRecord).toEqual({note:'Server fixed',archivedAt:100});
   if(db)store=await createPostgresStore({pool:pool as never});
   expect((await store.getIssueDetail(id)).issue?.archiveRecord).toEqual({note:'Server fixed',archivedAt:100});
   const metric=type==='error'?'errors':'failedRequests';
   const check=async (open:number, archived:number) => {
    for (const [status,n] of [['open',open],['archived',archived],['all',open+archived]] as const) {
     const totals=await store.getOverview({appKey:'example',status});
     expect(totals[metric]).toBe(n);
     expect(totals.issues).toBe(n?1:0);
     expect((await store.getAppsOverview(['example','empty'],status)).map(a=>a.totals[metric])).toEqual([n,0]);
     expect((await store.listIssues({status})).map(i=>i.eventCount)).toEqual(n?[n]:[]);
     expect((await store.listIssues({status,platform:'web',startTime:1})).map(i=>i.eventCount)).toEqual(n?[n]:[]);
     expect((await store.getIssueDetail(id,undefined,50,undefined,undefined,undefined,status)).events).toHaveLength(n);
    }
   }
   await store.ingestEvents([event]);
   await check(0,1);
   const next={...event,eventId:'two',timestamp:1};
   await store.ingestEvents([next,next]);
   await check(1,1);
   expect((await store.getIssueDetail(id)).issue).toMatchObject({status:'open',archivedAt:null,eventCount:2});
   await store.archiveIssue(id,300,'Server fixed');
   await check(0,2);
   await store.reopenIssue(id);
   await check(1,1);
   await store.archiveIssue(id,400,'Server fixed');
   await store.ingestEvents([{...event,eventId:'three',timestamp:2}]);
   await check(1,2);
   expect((await store.getIssueDetail(id)).issue).toMatchObject({status:'open',archiveRecord:{note:'Server fixed'}});
  }finally{await db?.close();}
 },30000);
});

import { expect, it } from 'vitest';
import { Pool } from 'pg';
import type { ErrorEvent } from '@health-guard/core';
import { createMemoryStore, createPostgresStore, type Store } from './store';
import { createServerApp } from './app';

async function verify(store: Store) {
  const app = createServerApp(store);
  const appKey = 'mixed';
  const day = 86400000;
  const now = day * 20000 + 3600000;
  try {
    for (const id of ['owner', 'visitor']) {
      await store.createUser({ id, email: id+'@example.org', passwordHash: '', createdAt: now });
      await store.createSession(id, id);
    }
    await store.createApp({ id:'test-web', name:'Example', appKey, type:'web', ownerUserId:'owner', createdAt:now });
    const event = (eventId:string, os?:string, timestamp=now): ErrorEvent => ({
      appKey, eventId, type:'error', errorType:'native', message:'Shared', fingerprint:'mixed-issue',
      timestamp, platform:'web', sessionId:'s', anonymousId:'a', sdkVersion: os ? 'desktop-1' : '0.4.0',
      release:eventId, breadcrumbs:[], context: os ? { client:'electron', os } : { os:'darwin' }
    });
    const issue = '/api/issues/mixed%3Amixed-issue';
    const report = '/api/client-report?appKey=mixed&end='+now;
    const read = (url:string, token='owner') => app.inject({ method:'GET', url, headers:{authorization:'Bearer '+token} });
    expect((await read(report,'bad')).statusCode).toBe(401);
    expect((await read(report,'visitor')).statusCode).toBe(404);
    expect((await read(report+'&client=bad')).statusCode).toBe(400);
    await store.ingestEvents([event('old','darwin',now-day),event('win','win32',now-10),event('web'),event('linux','linux'),
      ...Array.from({length:55},(_,i)=>event('mac-'+i,'darwin',now-5+i%5))]);
    const all = (await read(report)).json();
    expect(all.issues).toHaveLength(1);
    expect(all.issues[0].samples).toHaveLength(4);
    expect(all.clients.mac.trend).toEqual([0,0,0,0,0,1,55]);
    expect(all.clients.browser.errors).toBe(1);
    expect(all.clients.other.errors).toBe(1);
    const win = (await read(report+'&client=windows')).json();
    expect(win.totals).toMatchObject({events:1,errors:1,issues:1,affectedUsers:1});
    expect(win.issues[0]).toMatchObject({eventCount:1,lastSeenRelease:'win',lastSeenAt:now-10});
    expect((await read(issue+'?client=windows')).json().events.map((e:ErrorEvent)=>e.eventId)).toEqual(['win']);
    const detail = (await read(issue+'?client=mac')).json();
    expect(detail.events).toHaveLength(50);
    expect(detail.issue).toMatchObject({eventCount:56,firstSeenRelease:'old'});
    expect((await read(issue+'?client=windows&start='+now)).statusCode).toBe(404);
    const mac = (await read(report+'&client=mac&start='+(now-7))).json();
    expect(mac.totals.events).toBe(55);
    expect(mac.issues[0].eventCount).toBe(55);
    expect((await read(report+'&client=windows&start='+now)).json().issues).toHaveLength(0);
    await store.ingestEvents([true,false].map((success,i) => ({
      ...event('request-'+i), type:'http' as const, url:'/api/example', method:'GET',
      status:success?200:503, duration:42, success
    })));
    const browser = (await read(report+'&client=browser')).json();
    expect(browser.totals).toMatchObject({events:3,errors:1,failedRequests:1,issues:2});
    expect(browser.clients.browser.trend[6]).toBe(2);
    await store.archiveIssue('mixed:mixed-issue',now);
    expect((await read(report+'&client=mac')).json().issues).toHaveLength(0);
    expect((await read(report+'&client=mac&status=archived')).json().issues[0].eventCount).toBe(56);
    expect((await read(report)).json().clients.mac.trend).toEqual(Array(7).fill(0));
    await store.ingestEvents([event('again','darwin',now-100)]);
    for (const [status,n] of [['open',1],['archived',56],['all',57]] as const) {
      const result=(await read(report+'&client=mac&status='+status)).json();
      expect(result.totals.errors).toBe(n);
      expect(result.clients.mac.trend.reduce((a:number,b:number)=>a+b,0)).toBe(n);
      expect(result.issues[0].eventCount).toBe(n);
      const detail=(await read(issue+'?client=mac&status='+status)).json();
      expect(detail.issue.eventCount).toBe(n);
      expect(detail.events.some((e:ErrorEvent)=>e.eventId==='again')).toBe(status==='open'); // Older timestamp falls outside the latest 50 in all history.
      const batch=(await read('/api/apps/overview?appKeys=mixed&status='+status)).json();
      expect(batch.apps[0].totals).toEqual((await read('/api/overview?appKey=mixed&status='+status)).json().totals);
    }
    expect((await read('/api/apps/overview?appKeys=mixed&status=nope')).statusCode).toBe(400);
  } finally { await app.close(); }
}

it('scopes mixed client counts, release, trend, details and archives in memory',()=>verify(createMemoryStore()));
it.skipIf(!process.env.TEST_DATABASE_URL)('matches mixed client counts and details in PostgreSQL',async()=>{
  const connectionString=process.env.TEST_DATABASE_URL;
  const admin=new Pool({connectionString});
  const schema='clients_'+Date.now();
  const pool=new Pool({connectionString,options:'-c search_path='+schema});
  try {
    await admin.query('CREATE SCHEMA '+schema);
    await verify(await createPostgresStore({pool}));
  } finally {
    await pool.end();
    await admin.query('DROP SCHEMA IF EXISTS '+schema+' CASCADE');
    await admin.end();
  }
});

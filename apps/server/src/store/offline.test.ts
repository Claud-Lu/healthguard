import { PGlite } from '@electric-sql/pglite';
import { describe, expect, it } from 'vitest';
import type { ErrorEvent, HttpEvent } from '@health-guard/core';
import { isOfflineRequest } from './offline';
import { createServerApp } from '../app';
import { createMemoryStore, createPostgresStore } from './index';

const timestamp = 1700000000000;
const fields = { appKey: 'demo', platform: 'flutter' as const, timestamp, sessionId: 's', anonymousId: 'install', sdkVersion: 'test' };
const snapshot = { available: true, online: false, connected: false, transport: 'none', sampledAt: timestamp + 8 };
const diagnostics = { assessment: { category: 'network_unavailable' }, failedAt: timestamp, networkAtFailure: snapshot };
const outage: ErrorEvent = { ...fields, eventId: 'outage', type: 'error', errorType: 'native', message: 'connection failed',
  fingerprint: 'native:connection', breadcrumbs: [], context: { outageMethod: 'POST', outagePath: '/location', networkDiagnostics: diagnostics } };
const request: HttpEvent = { ...fields, eventId: 'http', type: 'http', method: 'GET', url: 'https://api.example.com/data',
  success: false, duration: 34, networkDiagnostic: { version: 1, category: 'offline', networkAvailability: 'available',
    network: { online: false, transport: 'none' }, timing: { availability: 'unavailable' }, recentChanges: [] } };

for (const mode of ['memory', 'postgres']) describe(mode + ' offline filtering', () => {
  it('retains raw events across retries without issues, notifications, detail leakage or startup recounts', async () => {
    const db = mode === 'postgres' ? new PGlite() : null;
    const query = async (sql: string, params: unknown[] = []) => {
      if (!params.length) { const results = await db!.exec(sql); return { rows: results.at(-1)?.rows ?? [] }; }
      return db!.query(sql, params);
    };
    const pool = { query, connect: async () => ({ query, release() {} }) };
    const make = () => db ? createPostgresStore({ pool: pool as never }) : createMemoryStore();
    const store = await make();
    const app = createServerApp(store, { notificationWorker: false });
    try {
      await store.createUser({ id: 'u', email: 'owner@example.com', passwordHash: '', createdAt: 1 });
      await store.createApp({ id: 'a', appKey: 'demo', name: 'Test', type: 'flutter', ownerUserId: 'u', createdAt: 1 });
      await store.notifications.saveSender('u', { host: 'smtp.example.com', port: 465, secure: true, username: 'test',
        fromEmail: 'sender@example.com', fromName: 'Test', passwordEncrypted: 'unused' });
      await store.notifications.saveRule('demo', { enabled: true, recipients: ['owner@example.com'], onNewIssue: true, onRegression: true, threshold: 2, cooldownMinutes: 0 });
      const send = (events: unknown[]) => app.inject({ method: 'POST', url: '/api/events/batch', payload: { appKey: 'demo', events } });
      const batch = [outage, request, { ...request, eventId: 'detail', context: { networkDiagnostics: diagnostics }, networkDiagnostic: undefined }];
      for (let i = 0; i < 2; i++) expect((await send(batch)).json()).toMatchObject({ accepted: 3 });
      expect(await store.listIssues()).toHaveLength(0);
      expect(await store.notifications.listJobs('u', 'demo')).toHaveLength(0);
      expect(await store.getOverview()).toEqual({ events: 3, errors: 0, failedRequests: 0, issues: 0, affectedUsers: 0 });
      expect((await store.getAppsOverview(['demo']))[0].totals).toEqual(await store.getOverview());
      expect((await store.listDevices({ appKey: 'demo' })).total).toBe(0);
      const mixed = [{ ...outage, eventId: 'real', context: {}, timestamp: timestamp - 3000 },
        { ...outage, eventId: 'repeat' }, { ...request, eventId: 'server', status: 502 }];
      expect((await send(mixed)).statusCode).toBe(202);
      expect(await store.notifications.listJobs('u', 'demo')).toHaveLength(2);
      if (db) {
        const saved = await db.query("SELECT payload FROM events WHERE type = 'offline_diagnostic' AND event_id = 'outage'");
        expect(saved.rows[0]).toMatchObject({ payload: { type: 'error', context: outage.context } });
        // Expired raw events must not cause a smaller historical issue count at restart.
        await db.query("UPDATE issues SET event_count = 17 WHERE error_type = 'http'");
      }
      const next = db ? await make() : store;
      const issues = await next.listIssues();
      expect(issues).toHaveLength(2);
      expect(issues.find(i => i.errorType === 'http')?.eventCount).toBe(db ? 17 : 1);
      const detail = await next.getIssueDetail('demo:native:connection');
      expect(detail.issue).toMatchObject({ eventCount: 1, lastSeenAt: timestamp - 3000 });
      expect(detail.events.map(e => e.eventId)).toEqual(['real']);
      expect(await next.getOverview()).toEqual({ events: 6, errors: 1, failedRequests: 1, issues: 2, affectedUsers: 1 });
    } finally { await app.close(); await db?.close(); }
  }, 30000);
});

describe('offline evidence across projects', () => {
  it('supports platform snapshots and explicit request errors without any app allowlist', () => {
    for (const platform of ['web', 'wechat-miniprogram', 'alipay-miniprogram', 'uniapp-app', 'uniapp-h5', 'flutter'] as const) {
      expect(isOfflineRequest({ ...request, platform, appKey: 'project-' + platform })).toBe(true);
    }
    expect(isOfflineRequest({ ...request, platform: 'web', networkDiagnostic: { ...request.networkDiagnostic!, network: { online: false } } })).toBe(true);
    expect(isOfflineRequest({ ...outage, errorType: 'request', context: {}, networkDiagnostic: request.networkDiagnostic })).toBe(true);
    expect(isOfflineRequest({ ...outage, context: { networkOutage: { path: '/v1', method: 'POST' }, networkDiagnostics: diagnostics } })).toBe(true);
  });

  it('keeps real responses, ordinary exceptions, missing or contradictory evidence and stale samples', () => {
    expect(isOfflineRequest({ ...request, success: true })).toBe(false);
    for (const status of [200, 400, 401, 502, 504]) expect(isOfflineRequest({ ...request, status })).toBe(false);
    expect(isOfflineRequest({ ...outage, context: { ...outage.context, originalError: { statusCode: 502 } } })).toBe(false);
    expect(isOfflineRequest({ ...outage, context: { networkDiagnostics: diagnostics }, networkDiagnostic: request.networkDiagnostic })).toBe(false);
    expect(isOfflineRequest({ ...outage, errorType: 'js' })).toBe(false);
    expect(isOfflineRequest({ ...request, networkDiagnostic: undefined, errorMessage: 'DNS lookup failed' })).toBe(false);
    for (const network of [{}, { online: true }, { online: false, transport: 'cellular' as const }, { online: false, validated: true }]) {
      expect(isOfflineRequest({ ...request, networkDiagnostic: { ...request.networkDiagnostic!, network } })).toBe(false);
    }
    expect(isOfflineRequest({ ...request, networkDiagnostic: { ...request.networkDiagnostic!, sampledAt: timestamp + 2001 } })).toBe(false);
    for (const report of [null, {}, { ...diagnostics, assessment: { category: 'response_timeout' } },
      ...[{ sampledAt: timestamp - 2001 }, { online: true }, { connected: true }, { available: false }, { transport: 'wifi' }, { validated: true }]
        .map(change => ({ ...diagnostics, networkAtFailure: { ...snapshot, ...change } }))]) {
      expect(isOfflineRequest({ ...request, context: { networkDiagnostics: report } })).toBe(false);
    }
  });
});

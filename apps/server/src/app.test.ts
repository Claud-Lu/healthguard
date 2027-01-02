import { describe, expect, it } from 'vitest';
import { createServerApp } from './app';
import { createMemoryStore } from './store';

describe('collector api', () => {
  it('exposes a health check under the api prefix for reverse proxies', async () => {
    const app = createServerApp(createMemoryStore());

    const response = await app.inject({
      method: 'GET',
      url: '/api/health'
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      ok: true,
      service: 'healthguard-server'
    });

    await app.close();
  });

  it('registers a local user, returns a session token, and exposes the profile', async () => {
    const app = createServerApp(createMemoryStore());

    const register = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { email: 'owner@example.com', password: 'secret123' }
    });
    const token = register.json().token;
    const me = await app.inject({
      method: 'GET',
      url: '/api/auth/me',
      headers: { authorization: `Bearer ${token}` }
    });

    expect(register.statusCode).toBe(201);
    expect(token).toMatch(/^session_/);
    expect(register.json().user).toMatchObject({
      email: 'owner@example.com'
    });
    expect(register.json().user.passwordHash).toBeUndefined();
    expect(me.statusCode).toBe(200);
    expect(me.json().user).toMatchObject({
      email: 'owner@example.com'
    });

    await app.close();
  });

  it('requires login for app management and isolates app lists by user', async () => {
    const app = createServerApp(createMemoryStore());
    const first = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { email: 'first@example.com', password: 'secret123' }
    });
    const second = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { email: 'second@example.com', password: 'secret123' }
    });

    const unauthorized = await app.inject({
      method: 'GET',
      url: '/api/apps'
    });
    const create = await app.inject({
      method: 'POST',
      url: '/api/apps',
      headers: { authorization: `Bearer ${first.json().token}` },
      payload: { name: 'Admin Console', type: 'web' }
    });
    const firstList = await app.inject({
      method: 'GET',
      url: '/api/apps',
      headers: { authorization: `Bearer ${first.json().token}` }
    });
    const secondList = await app.inject({
      method: 'GET',
      url: '/api/apps',
      headers: { authorization: `Bearer ${second.json().token}` }
    });

    expect(unauthorized.statusCode).toBe(401);
    expect(create.statusCode).toBe(201);
    expect(create.json().app).toMatchObject({
      name: 'Admin Console',
      type: 'web'
    });
    expect(create.json().app.appKey).toMatch(/^web_/);
    expect(firstList.json().apps).toHaveLength(1);
    expect(firstList.json().apps[0]).toMatchObject({
      name: 'Admin Console',
      type: 'web'
    });
    expect(secondList.json().apps).toHaveLength(0);

    await app.close();
  });

  it('logs in with a registered account and rejects duplicate registrations', async () => {
    const app = createServerApp(createMemoryStore());

    await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { email: 'owner@example.com', password: 'secret123' }
    });
    const duplicate = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { email: 'owner@example.com', password: 'secret123' }
    });
    const login = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { email: 'owner@example.com', password: 'secret123' }
    });
    const badLogin = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { email: 'owner@example.com', password: 'wrong-pass' }
    });

    expect(duplicate.statusCode).toBe(409);
    expect(login.statusCode).toBe(200);
    expect(login.json().token).toMatch(/^session_/);
    expect(badLogin.statusCode).toBe(401);

    await app.close();
  });

  it('returns stable auth error codes for friendly dashboard messages', async () => {
    const app = createServerApp(createMemoryStore());

    const invalidEmail = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { email: 'not-an-email', password: 'secret123' }
    });
    const shortPassword = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { email: 'owner@example.com', password: '1234567' }
    });

    await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { email: 'owner@example.com', password: 'secret123' }
    });
    const duplicate = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { email: 'owner@example.com', password: 'secret123' }
    });
    const badLogin = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { email: 'owner@example.com', password: 'wrong-pass' }
    });

    expect(invalidEmail.statusCode).toBe(400);
    expect(invalidEmail.json()).toMatchObject({
      code: 'INVALID_EMAIL',
      message: 'Please enter a valid email address.'
    });
    expect(shortPassword.statusCode).toBe(400);
    expect(shortPassword.json()).toMatchObject({
      code: 'PASSWORD_TOO_SHORT',
      message: 'Password must be at least 8 characters.'
    });
    expect(duplicate.statusCode).toBe(409);
    expect(duplicate.json().code).toBe('EMAIL_ALREADY_REGISTERED');
    expect(badLogin.statusCode).toBe(401);
    expect(badLogin.json().code).toBe('INVALID_CREDENTIALS');

    await app.close();
  });

  it('creates apps and lists app keys for SDK integration', async () => {
    const app = createServerApp(createMemoryStore());
    const register = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { email: 'demo@example.com', password: 'secret123' }
    });
    const headers = { authorization: `Bearer ${register.json().token}` };

    const create = await app.inject({
      method: 'POST',
      url: '/api/apps',
      headers,
      payload: { name: 'Demo Web', type: 'web' }
    });
    const list = await app.inject({
      method: 'GET',
      url: '/api/apps',
      headers
    });

    expect(create.statusCode).toBe(201);
    expect(create.json().app).toMatchObject({
      name: 'Demo Web',
      type: 'web'
    });
    expect(create.json().app.appKey).toMatch(/^web_/);
    expect(list.json().apps).toMatchObject([
      {
        name: 'Demo Web',
        type: 'web',
        appKey: create.json().app.appKey
      }
    ]);

    await app.close();
  });

  it('stores a batch and aggregates repeated errors into one issue', async () => {
    const app = createServerApp(createMemoryStore());

    const register = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { email: 'owner@example.com', password: 'secret123' }
    });
    const token = register.json().token;
    const headers = { authorization: `Bearer ${token}` };

    const payload = {
      appKey: 'demo-app',
      events: [
        {
          eventId: 'evt_1',
          appKey: 'demo-app',
          platform: 'web',
          type: 'error',
          timestamp: 1710000000000,
          sessionId: 'session-1',
          anonymousId: 'anon-1',
          sdkVersion: '0.1.0',
          errorType: 'js',
          message: 'boom',
          fingerprint: 'js:boom',
          breadcrumbs: []
        },
        {
          eventId: 'evt_2',
          appKey: 'demo-app',
          platform: 'web',
          type: 'error',
          timestamp: 1710000000100,
          sessionId: 'session-2',
          anonymousId: 'anon-2',
          sdkVersion: '0.1.0',
          errorType: 'js',
          message: 'boom',
          fingerprint: 'js:boom',
          breadcrumbs: []
        }
      ]
    };

    const ingest = await app.inject({
      method: 'POST',
      url: '/api/events/batch',
      payload
    });
    const issues = await app.inject({
      method: 'GET',
      url: '/api/issues?appKey=demo-app',
      headers
    });

    expect(ingest.statusCode).toBe(202);
    expect(ingest.json()).toMatchObject({ accepted: 2 });
    expect(issues.statusCode).toBe(200);
    expect(issues.json().issues).toMatchObject([
      {
        appKey: 'demo-app',
        fingerprint: 'js:boom',
        eventCount: 2,
        message: 'boom'
      }
    ]);

    await app.close();
  });

  it('rejects malformed event batches', async () => {
    const app = createServerApp(createMemoryStore());

    const response = await app.inject({
      method: 'POST',
      url: '/api/events/batch',
      payload: { appKey: 'demo-app', events: [] }
    });

    expect(response.statusCode).toBe(400);
    expect(response.json().message).toContain('Invalid event batch');

    await app.close();
  });

  it('returns overview metrics and issue detail with recent events', async () => {
    const app = createServerApp(createMemoryStore());

    const register = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { email: 'owner@example.com', password: 'secret123' }
    });
    const token = register.json().token;
    const headers = { authorization: `Bearer ${token}` };

    const payload = {
      appKey: 'demo-app',
      events: [
        {
          eventId: 'evt_error',
          appKey: 'demo-app',
          platform: 'web',
          type: 'error',
          timestamp: 1710000000000,
          sessionId: 'session-1',
          anonymousId: 'anon-1',
          sdkVersion: '0.1.0',
          errorType: 'js',
          message: 'boom',
          stack: 'Error: boom',
          fingerprint: 'js:boom',
          breadcrumbs: [{ type: 'manual', message: 'clicked save', timestamp: 1709999999990 }]
        },
        {
          eventId: 'evt_http',
          appKey: 'demo-app',
          platform: 'web',
          type: 'http',
          timestamp: 1710000001000,
          sessionId: 'session-1',
          anonymousId: 'anon-1',
          sdkVersion: '0.1.0',
          method: 'GET',
          url: 'https://api.example.com/fail',
          status: 500,
          duration: 120,
          success: false,
          errorMessage: 'Internal Server Error'
        }
      ]
    };

    await app.inject({ method: 'POST', url: '/api/events/batch', payload });
    const overview = await app.inject({ method: 'GET', url: '/api/overview?appKey=demo-app', headers });
    const detail = await app.inject({ method: 'GET', url: '/api/issues/demo-app%3Ajs%3Aboom', headers });

    expect(overview.statusCode).toBe(200);
    expect(overview.json()).toMatchObject({
      totals: {
        events: 2,
        errors: 1,
        failedRequests: 1,
        affectedUsers: 1,
        issues: 2
      }
    });
    expect(detail.statusCode).toBe(200);
    expect(detail.json().issue).toMatchObject({
      id: 'demo-app:js:boom',
      message: 'boom'
    });
    expect(detail.json().events).toHaveLength(1);
    expect(detail.json().events[0]).toMatchObject({
      eventId: 'evt_error',
      stack: 'Error: boom'
    });

    // Since we can't easily know the exact http fingerprint hash, query issues list instead
    const issuesList = await app.inject({ method: 'GET', url: '/api/issues?appKey=demo-app', headers });
    expect(issuesList.statusCode).toBe(200);
    const issues = issuesList.json().issues;
    expect(issues).toHaveLength(2);
    const httpIssue = issues.find((i: { errorType: string }) => i.errorType === 'http');
    expect(httpIssue).toBeDefined();
    expect(httpIssue.message).toBe('GET https://api.example.com/fail [http; HTTP 500] - Internal Server Error');

    const httpDetail = await app.inject({ method: 'GET', url: `/api/issues/${encodeURIComponent(httpIssue.id)}`, headers });
    expect(httpDetail.statusCode).toBe(200);
    expect(httpDetail.json().issue.errorType).toBe('http');
    expect(httpDetail.json().events).toHaveLength(1);
    expect(httpDetail.json().events[0]).toMatchObject({
      eventId: 'evt_http',
      type: 'http'
    });

    await app.close();
  });

  it('aggregates platform distribution and filters issues/events by platform', async () => {
    const app = createServerApp(createMemoryStore());

    const register = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { email: 'owner@example.com', password: 'secret123' }
    });
    const token = register.json().token;
    const headers = { authorization: `Bearer ${token}` };

    const payload = {
      appKey: 'demo-app',
      events: [
        {
          eventId: 'evt_1',
          appKey: 'demo-app',
          platform: 'uniapp-h5',
          type: 'error',
          timestamp: 1710000000000,
          sessionId: 'session-1',
          anonymousId: 'anon-1',
          sdkVersion: '0.1.0',
          errorType: 'js',
          message: 'boom',
          fingerprint: 'js:boom',
          breadcrumbs: []
        },
        {
          eventId: 'evt_2',
          appKey: 'demo-app',
          platform: 'uniapp-wechat',
          type: 'error',
          timestamp: 1710000000100,
          sessionId: 'session-2',
          anonymousId: 'anon-2',
          sdkVersion: '0.1.0',
          errorType: 'js',
          message: 'boom',
          fingerprint: 'js:boom',
          breadcrumbs: []
        },
        {
          eventId: 'evt_3',
          appKey: 'demo-app',
          platform: 'uniapp-wechat',
          type: 'error',
          timestamp: 1710000000200,
          sessionId: 'session-3',
          anonymousId: 'anon-3',
          sdkVersion: '0.1.0',
          errorType: 'js',
          message: 'boom',
          fingerprint: 'js:boom',
          breadcrumbs: []
        }
      ]
    };

    await app.inject({ method: 'POST', url: '/api/events/batch', payload });

    const issuesAll = await app.inject({ method: 'GET', url: '/api/issues?appKey=demo-app', headers });
    const issuesH5 = await app.inject({ method: 'GET', url: '/api/issues?appKey=demo-app&platform=uniapp-h5', headers });
    const issuesWechat = await app.inject({ method: 'GET', url: '/api/issues?appKey=demo-app&platform=uniapp-wechat', headers });
    const issuesUnknown = await app.inject({ method: 'GET', url: '/api/issues?appKey=demo-app&platform=unknown', headers });

    expect(issuesAll.json().issues).toHaveLength(1);
    expect(issuesAll.json().issues[0]).toMatchObject({
      eventCount: 3,
      platformDistribution: { 'uniapp-h5': 1, 'uniapp-wechat': 2 }
    });

    expect(issuesH5.json().issues).toHaveLength(1);
    expect(issuesWechat.json().issues).toHaveLength(1);
    expect(issuesUnknown.json().issues).toHaveLength(0);

    const overviewH5 = await app.inject({ method: 'GET', url: '/api/overview?appKey=demo-app&platform=uniapp-h5', headers });
    expect(overviewH5.json().totals).toMatchObject({ events: 1, errors: 1, issues: 1 });

    const overviewWechat = await app.inject({ method: 'GET', url: '/api/overview?appKey=demo-app&platform=uniapp-wechat', headers });
    expect(overviewWechat.json().totals).toMatchObject({ events: 2, errors: 2, issues: 1 });

    const detailH5 = await app.inject({ method: 'GET', url: '/api/issues/demo-app%3Ajs%3Aboom?platform=uniapp-h5', headers });
    expect(detailH5.json().events).toHaveLength(1);
    expect(detailH5.json().events[0].platform).toBe('uniapp-h5');

    const detailWechat = await app.inject({ method: 'GET', url: '/api/issues/demo-app%3Ajs%3Aboom?platform=uniapp-wechat', headers });
    expect(detailWechat.json().events).toHaveLength(2);

    await app.close();
  });

  it('archives owned issues, separates recurrence from history, and supports explicit reopening', async () => {
    const store = createMemoryStore();
    const app = createServerApp(store);

    const register = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { email: 'owner@example.com', password: 'secret123' }
    });
    const headers = { authorization: `Bearer ${register.json().token}` };
    await store.createApp({ id: 'owned-demo', appKey: 'demo-app', name: 'Demo', type: 'web', ownerUserId: register.json().user.id, createdAt: 1 });

    await app.inject({
      method: 'POST',
      url: '/api/events/batch',
      payload: {
        appKey: 'demo-app',
        events: [
          {
            eventId: 'evt_1',
            appKey: 'demo-app',
            platform: 'web',
            type: 'error',
            timestamp: 1710000000000,
            sessionId: 'session-1',
            anonymousId: 'anon-1',
            sdkVersion: '0.1.0',
            errorType: 'js',
            message: 'boom',
            fingerprint: 'js:boom',
            breadcrumbs: []
          }
        ]
      }
    });
    await app.inject({
      method: 'PATCH',
      url: '/api/issues/demo-app%3Ajs%3Aboom/verified',
      headers,
      payload: { verifiedInRelease: 'manual' }
    });

    const archive = await app.inject({
      method: 'PATCH',
      url: '/api/issues/demo-app%3Ajs%3Aboom/archive',
      headers
    });
    const openIssues = await app.inject({ method: 'GET', url: '/api/issues?appKey=demo-app', headers });
    const archivedIssues = await app.inject({ method: 'GET', url: '/api/issues?appKey=demo-app&status=archived', headers });
    const openOverview = await app.inject({ method: 'GET', url: '/api/overview?appKey=demo-app', headers });
    const archivedOverview = await app.inject({ method: 'GET', url: '/api/overview?appKey=demo-app&status=archived', headers });

    expect(archive.statusCode).toBe(200);
    expect(archive.json().issue).toMatchObject({
      id: 'demo-app:js:boom',
      archived: true,
      status: 'archived'
    });
    expect(archive.json().issue.archivedAt).toEqual(expect.any(Number));
    expect(openIssues.json().issues).toHaveLength(0);
    expect(archivedIssues.json().issues).toHaveLength(1);
    expect(archivedIssues.json().issues[0]).toMatchObject({
      id: 'demo-app:js:boom',
      archived: true,
      status: 'archived'
    });
    expect(openOverview.json().totals.issues).toBe(0);
    expect(archivedOverview.json().totals.issues).toBe(1);

    await app.inject({
      method: 'POST',
      url: '/api/events/batch',
      payload: {
        appKey: 'demo-app',
        events: [
          {
            eventId: 'evt_2',
            appKey: 'demo-app',
            platform: 'web',
            type: 'error',
            timestamp: 1710000005000,
            sessionId: 'session-2',
            anonymousId: 'anon-2',
            sdkVersion: '0.1.0',
            errorType: 'js',
            message: 'boom',
            fingerprint: 'js:boom',
            breadcrumbs: []
          }
        ]
      }
    });

    const stillArchived = await app.inject({ method: 'GET', url: '/api/issues?appKey=demo-app&status=archived', headers });
    expect(stillArchived.json().issues[0]).toMatchObject({ historical: true, eventCount: 1 });
    expect((await app.inject({ method: 'GET', url: '/api/issues?appKey=demo-app', headers })).json().issues[0].eventCount).toBe(1);
    await app.inject({ method: 'PATCH', url: '/api/issues/demo-app%3Ajs%3Aboom/archive', headers });
    await app.inject({ method: 'PATCH', url: '/api/issues/demo-app%3Ajs%3Aboom/reopen', headers });
    const reopenedIssues = await app.inject({ method: 'GET', url: '/api/issues?appKey=demo-app', headers });
    const archivedAfterRecurrence = await app.inject({ method: 'GET', url: '/api/issues?appKey=demo-app&status=archived', headers });

    expect(reopenedIssues.json().issues).toHaveLength(1);
    expect(reopenedIssues.json().issues[0]).toMatchObject({
      id: 'demo-app:js:boom',
      archived: false,
      archivedAt: null,
      eventCount: 1
    });
    expect(archivedAfterRecurrence.json().issues).toHaveLength(1);

    await app.close();
  });

  it('tracks issue releases and supports fixed and verified release workflow', async () => {
    const store = createMemoryStore();
    const app = createServerApp(store);

    const register = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { email: 'owner@example.com', password: 'secret123' }
    });
    const headers = { authorization: `Bearer ${register.json().token}` };
    await store.createApp({ id: 'owned-demo', appKey: 'demo-app', name: 'Demo', type: 'web', ownerUserId: register.json().user.id, createdAt: 1 });

    await app.inject({
      method: 'POST',
      url: '/api/events/batch',
      payload: {
        appKey: 'demo-app',
        events: [
          {
            eventId: 'evt_release_1',
            appKey: 'demo-app',
            platform: 'web',
            type: 'error',
            timestamp: 1710000000000,
            sessionId: 'session-1',
            anonymousId: 'anon-1',
            release: '1.1.10',
            sdkVersion: '0.1.0',
            errorType: 'js',
            message: 'boom',
            fingerprint: 'js:boom',
            breadcrumbs: []
          },
          {
            eventId: 'evt_release_2',
            appKey: 'demo-app',
            platform: 'web',
            type: 'error',
            timestamp: 1710000005000,
            sessionId: 'session-2',
            anonymousId: 'anon-2',
            release: '1.1.11',
            sdkVersion: '0.1.0',
            errorType: 'js',
            message: 'boom',
            fingerprint: 'js:boom',
            breadcrumbs: []
          }
        ]
      }
    });

    const issues = await app.inject({ method: 'GET', url: '/api/issues?appKey=demo-app', headers });
    expect(issues.json().issues[0]).toMatchObject({
      firstSeenRelease: '1.1.10',
      lastSeenRelease: '1.1.11',
      fixedInRelease: null,
      verifiedInRelease: null,
      fixPrUrl: null,
      status: 'open',
      archived: false
    });

    const fixed = await app.inject({
      method: 'PATCH',
      url: '/api/issues/demo-app%3Ajs%3Aboom/fixed',
      headers,
      payload: { fixedInRelease: '1.1.12' }
    });
    expect(fixed.statusCode).toBe(200);
    expect(fixed.json().issue).toMatchObject({
      fixedInRelease: '1.1.12',
      status: 'fixed_pending_release',
      archived: false
    });

    const archiveBeforeVerification = await app.inject({
      method: 'PATCH',
      url: '/api/issues/demo-app%3Ajs%3Aboom/archive',
      headers
    });
    expect(archiveBeforeVerification.statusCode).toBe(200);

    const verified = await app.inject({
      method: 'PATCH',
      url: '/api/issues/demo-app%3Ajs%3Aboom/verified',
      headers,
      payload: { verifiedInRelease: '1.1.12' }
    });
    expect(verified.statusCode).toBe(200);
    expect(verified.json().issue).toMatchObject({
      verifiedInRelease: '1.1.12',
      status: 'resolved',
      archived: false
    });

    const archive = await app.inject({
      method: 'PATCH',
      url: '/api/issues/demo-app%3Ajs%3Aboom/archive',
      headers
    });
    expect(archive.statusCode).toBe(200);
    expect(archive.json().issue).toMatchObject({
      verifiedInRelease: '1.1.12',
      status: 'archived',
      archived: true
    });

    await app.close();
  });

  it('sets, validates, and clears issue fix PR links', async () => {
    const store = createMemoryStore();
    const app = createServerApp(store);

    const register = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { email: 'owner@example.com', password: 'secret123' }
    });
    const headers = { authorization: `Bearer ${register.json().token}` };
    await store.createApp({ id: 'owned-demo', appKey: 'demo-app', name: 'Demo', type: 'web', ownerUserId: register.json().user.id, createdAt: 1 });

    await app.inject({
      method: 'POST',
      url: '/api/events/batch',
      payload: {
        appKey: 'demo-app',
        events: [
          {
            eventId: 'evt_fix_pr',
            appKey: 'demo-app',
            platform: 'web',
            type: 'error',
            timestamp: 1710000000000,
            sessionId: 'session-1',
            anonymousId: 'anon-1',
            release: '1.1.10',
            sdkVersion: '0.1.0',
            errorType: 'js',
            message: 'boom',
            fingerprint: 'js:boom',
            breadcrumbs: []
          }
        ]
      }
    });

    const unauthorized = await app.inject({
      method: 'PATCH',
      url: '/api/issues/demo-app%3Ajs%3Aboom/fix-pr',
      payload: { fixPrUrl: 'https://github.com/acme/app/pull/42' }
    });
    expect(unauthorized.statusCode).toBe(401);

    const set = await app.inject({
      method: 'PATCH',
      url: '/api/issues/demo-app%3Ajs%3Aboom/fix-pr',
      headers,
      payload: { fixPrUrl: 'https://github.com/acme/app/pull/42' }
    });
    expect(set.statusCode).toBe(200);
    expect(set.json().issue).toMatchObject({ fixPrUrl: 'https://github.com/acme/app/pull/42' });

    const listed = await app.inject({ method: 'GET', url: '/api/issues?appKey=demo-app', headers });
    expect(listed.json().issues[0].fixPrUrl).toBe('https://github.com/acme/app/pull/42');

    const invalidUrl = await app.inject({
      method: 'PATCH',
      url: '/api/issues/demo-app%3Ajs%3Aboom/fix-pr',
      headers,
      payload: { fixPrUrl: 'not-a-url' }
    });
    expect(invalidUrl.statusCode).toBe(400);

    const nonHttp = await app.inject({
      method: 'PATCH',
      url: '/api/issues/demo-app%3Ajs%3Aboom/fix-pr',
      headers,
      payload: { fixPrUrl: 'javascript:alert(1)' }
    });
    expect(nonHttp.statusCode).toBe(400);

    const missing = await app.inject({
      method: 'PATCH',
      url: '/api/issues/demo-app%3Anope/fix-pr',
      headers,
      payload: { fixPrUrl: 'https://github.com/acme/app/pull/42' }
    });
    expect(missing.statusCode).toBe(404);

    const cleared = await app.inject({
      method: 'PATCH',
      url: '/api/issues/demo-app%3Ajs%3Aboom/fix-pr',
      headers,
      payload: { fixPrUrl: '  ' }
    });
    expect(cleared.statusCode).toBe(200);
    expect(cleared.json().issue).toMatchObject({ fixPrUrl: null });

    await app.close();
  });

  it('keeps verified issues resolved for older-release recurrences and reopens them for fixed-or-newer releases', async () => {
    const store = createMemoryStore();
    const app = createServerApp(store);

    const register = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { email: 'owner@example.com', password: 'secret123' }
    });
    const headers = { authorization: `Bearer ${register.json().token}` };
    await store.createApp({ id: 'owned-demo', appKey: 'demo-app', name: 'Demo', type: 'web', ownerUserId: register.json().user.id, createdAt: 1 });

    await app.inject({
      method: 'POST',
      url: '/api/events/batch',
      payload: {
        appKey: 'demo-app',
        events: [
          {
            eventId: 'evt_initial',
            appKey: 'demo-app',
            platform: 'web',
            type: 'error',
            timestamp: 1710000000000,
            sessionId: 'session-1',
            anonymousId: 'anon-1',
            release: '1.1.10',
            sdkVersion: '0.1.0',
            errorType: 'js',
            message: 'boom',
            fingerprint: 'js:boom',
            breadcrumbs: []
          }
        ]
      }
    });
    await app.inject({
      method: 'PATCH',
      url: '/api/issues/demo-app%3Ajs%3Aboom/fixed',
      headers,
      payload: { fixedInRelease: '1.1.12' }
    });
    await app.inject({
      method: 'PATCH',
      url: '/api/issues/demo-app%3Ajs%3Aboom/verified',
      headers,
      payload: { verifiedInRelease: '1.1.12' }
    });

    await app.inject({
      method: 'POST',
      url: '/api/events/batch',
      payload: {
        appKey: 'demo-app',
        events: [
          {
            eventId: 'evt_old_release',
            appKey: 'demo-app',
            platform: 'web',
            type: 'error',
            timestamp: 1710000005000,
            sessionId: 'session-2',
            anonymousId: 'anon-2',
            release: '1.1.11',
            sdkVersion: '0.1.0',
            errorType: 'js',
            message: 'boom',
            fingerprint: 'js:boom',
            breadcrumbs: []
          }
        ]
      }
    });
    const afterOldRelease = await app.inject({ method: 'GET', url: '/api/issues/demo-app%3Ajs%3Aboom', headers });
    expect(afterOldRelease.json().issue).toMatchObject({
      lastSeenRelease: '1.1.11',
      fixedInRelease: '1.1.12',
      verifiedInRelease: '1.1.12',
      status: 'resolved',
      archived: false
    });

    await app.inject({
      method: 'POST',
      url: '/api/events/batch',
      payload: {
        appKey: 'demo-app',
        events: [
          {
            eventId: 'evt_regression',
            appKey: 'demo-app',
            platform: 'web',
            type: 'error',
            timestamp: 1710000010000,
            sessionId: 'session-3',
            anonymousId: 'anon-3',
            release: '1.1.12',
            sdkVersion: '0.1.0',
            errorType: 'js',
            message: 'boom',
            fingerprint: 'js:boom',
            breadcrumbs: []
          }
        ]
      }
    });
    const afterRegression = await app.inject({ method: 'GET', url: '/api/issues/demo-app%3Ajs%3Aboom', headers });
    expect(afterRegression.json().issue).toMatchObject({
      lastSeenRelease: '1.1.12',
      status: 'open',
      archived: false,
      archivedAt: null
    });

    await app.close();
  });

  it('filters overview and issues by recent time range', async () => {
    const app = createServerApp(createMemoryStore());

    const register = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { email: 'owner@example.com', password: 'secret123' }
    });
    const headers = { authorization: `Bearer ${register.json().token}` };

    await app.inject({
      method: 'POST',
      url: '/api/events/batch',
      payload: {
        appKey: 'demo-app',
        events: [
          {
            eventId: 'evt_old',
            appKey: 'demo-app',
            platform: 'web',
            type: 'error',
            timestamp: 1710000000000,
            sessionId: 'session-1',
            anonymousId: 'anon-1',
            sdkVersion: '0.1.0',
            errorType: 'js',
            message: 'old boom',
            fingerprint: 'js:old',
            breadcrumbs: []
          },
          {
            eventId: 'evt_new',
            appKey: 'demo-app',
            platform: 'web',
            type: 'error',
            timestamp: 1710604800000,
            sessionId: 'session-2',
            anonymousId: 'anon-2',
            sdkVersion: '0.1.0',
            errorType: 'js',
            message: 'new boom',
            fingerprint: 'js:new',
            breadcrumbs: []
          }
        ]
      }
    });

    const url = '/api/issues?appKey=demo-app&start=1710500000000&end=1710700000000';
    const issues = await app.inject({ method: 'GET', url, headers });
    const overview = await app.inject({ method: 'GET', url: '/api/overview?appKey=demo-app&start=1710500000000&end=1710700000000', headers });

    expect(issues.statusCode).toBe(200);
    expect(issues.json().issues).toHaveLength(1);
    expect(issues.json().issues[0]).toMatchObject({
      id: 'demo-app:js:new',
      message: 'new boom'
    });
    expect(overview.json().totals).toMatchObject({
      events: 1,
      errors: 1,
      issues: 1
    });

    await app.close();
  });

  it('creates and lists repair tasks for an owned issue', async () => {
    const app = createServerApp(createMemoryStore());

    const register = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { email: 'owner@example.com', password: 'secret123' }
    });
    const headers = { authorization: `Bearer ${register.json().token}` };

    const createdApp = await app.inject({
      method: 'POST',
      url: '/api/apps',
      headers,
      payload: { name: 'Demo App', type: 'web' }
    });
    const appKey = createdApp.json().app.appKey;
    await app.inject({
      method: 'POST',
      url: '/api/events/batch',
      payload: {
        appKey,
        events: [
          {
            eventId: 'evt_repair',
            appKey,
            platform: 'web',
            type: 'error',
            timestamp: 1710000000000,
            sessionId: 'session-1',
            anonymousId: 'anon-1',
            sdkVersion: '0.1.0',
            errorType: 'js',
            message: 'repair me',
            fingerprint: 'js:repair',
            breadcrumbs: []
          }
        ]
      }
    });

    const create = await app.inject({
      method: 'POST',
      url: '/api/repair-tasks',
      headers,
      payload: {
        issueId: `${appKey}:js:repair`,
        agent: 'hermes',
        repoUrl: 'git@github.com:example/demo.git',
        baseBranch: 'main'
      }
    });
    const list = await app.inject({
      method: 'GET',
      url: `/api/repair-tasks?appKey=${encodeURIComponent(appKey)}`,
      headers
    });
    const detail = await app.inject({
      method: 'GET',
      url: `/api/repair-tasks/${create.json().task?.id}`,
      headers
    });

    expect(create.statusCode).toBe(201);
    expect(create.json().task).toMatchObject({
      issueId: `${appKey}:js:repair`,
      appKey,
      status: 'pending',
      agent: 'hermes',
      repoUrl: 'git@github.com:example/demo.git',
      baseBranch: 'main'
    });
    expect(list.statusCode).toBe(200);
    expect(list.json().tasks).toHaveLength(1);
    expect(list.json().tasks[0]).toMatchObject({
      id: create.json().task.id,
      issueId: `${appKey}:js:repair`
    });
    expect(detail.statusCode).toBe(200);
    expect(detail.json().notes).toMatchObject([
      {
        actor: 'healthguard',
        message: 'Repair task created.'
      }
    ]);

    await app.close();
  });

  it('prevents users from creating repair tasks for issues they do not own', async () => {
    const app = createServerApp(createMemoryStore());

    const owner = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { email: 'owner@example.com', password: 'secret123' }
    });
    const other = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { email: 'other@example.com', password: 'secret123' }
    });
    const ownerHeaders = { authorization: `Bearer ${owner.json().token}` };
    const otherHeaders = { authorization: `Bearer ${other.json().token}` };

    const createdApp = await app.inject({
      method: 'POST',
      url: '/api/apps',
      headers: ownerHeaders,
      payload: { name: 'Demo App', type: 'web' }
    });
    const appKey = createdApp.json().app.appKey;
    await app.inject({
      method: 'POST',
      url: '/api/events/batch',
      payload: {
        appKey,
        events: [
          {
            eventId: 'evt_forbidden',
            appKey,
            platform: 'web',
            type: 'error',
            timestamp: 1710000000000,
            sessionId: 'session-1',
            anonymousId: 'anon-1',
            sdkVersion: '0.1.0',
            errorType: 'js',
            message: 'private boom',
            fingerprint: 'js:private',
            breadcrumbs: []
          }
        ]
      }
    });

    const create = await app.inject({
      method: 'POST',
      url: '/api/repair-tasks',
      headers: otherHeaders,
      payload: {
        issueId: `${appKey}:js:private`,
        agent: 'hermes',
        repoUrl: 'git@github.com:example/demo.git',
        baseBranch: 'main'
      }
    });

    expect(create.statusCode).toBe(404);

    await app.close();
  });

  it('cancels a pending repair task', async () => {
    const app = createServerApp(createMemoryStore());

    const register = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { email: 'owner@example.com', password: 'secret123' }
    });
    const headers = { authorization: `Bearer ${register.json().token}` };

    const createdApp = await app.inject({
      method: 'POST',
      url: '/api/apps',
      headers,
      payload: { name: 'Demo App', type: 'web' }
    });
    const appKey = createdApp.json().app.appKey;
    await app.inject({
      method: 'POST',
      url: '/api/events/batch',
      payload: {
        appKey,
        events: [
          {
            eventId: 'evt_cancel',
            appKey,
            platform: 'web',
            type: 'error',
            timestamp: 1710000000000,
            sessionId: 'session-1',
            anonymousId: 'anon-1',
            sdkVersion: '0.1.0',
            errorType: 'js',
            message: 'cancel me',
            fingerprint: 'js:cancel',
            breadcrumbs: []
          }
        ]
      }
    });
    const create = await app.inject({
      method: 'POST',
      url: '/api/repair-tasks',
      headers,
      payload: {
        issueId: `${appKey}:js:cancel`,
        agent: 'hermes',
        repoUrl: 'git@github.com:example/demo.git',
        baseBranch: 'main'
      }
    });

    const cancel = await app.inject({
      method: 'POST',
      url: `/api/repair-tasks/${create.json().task?.id}/cancel`,
      headers
    });

    expect(cancel.statusCode).toBe(200);
    expect(cancel.json().task).toMatchObject({
      id: create.json().task.id,
      status: 'canceled'
    });

    await app.close();
  });

  it('lets an agent list, claim, inspect payload, and update a repair task', async () => {
    const app = createServerApp(createMemoryStore(), { agentToken: 'test-agent-token' });

    const register = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { email: 'owner@example.com', password: 'secret123' }
    });
    const headers = { authorization: `Bearer ${register.json().token}` };

    const createdApp = await app.inject({
      method: 'POST',
      url: '/api/apps',
      headers,
      payload: { name: 'Agent Demo', type: 'web' }
    });
    const appKey = createdApp.json().app.appKey;
    await app.inject({
      method: 'POST',
      url: '/api/events/batch',
      payload: {
        appKey,
        events: [
          {
            eventId: 'evt_agent',
            appKey,
            platform: 'web',
            type: 'error',
            timestamp: 1710000000000,
            sessionId: 'session-1',
            anonymousId: 'anon-1',
            sdkVersion: '0.1.0',
            errorType: 'js',
            message: 'agent repair me',
            fingerprint: 'js:agent',
            breadcrumbs: []
          }
        ]
      }
    });
    const create = await app.inject({
      method: 'POST',
      url: '/api/repair-tasks',
      headers,
      payload: {
        issueId: `${appKey}:js:agent`,
        agent: 'codex',
        repoUrl: 'git@github.com:example/agent-demo.git',
        baseBranch: 'main'
      }
    });
    const taskId = create.json().task.id;
    const agentHeaders = { authorization: 'Bearer test-agent-token' };

    const unauthorized = await app.inject({
      method: 'GET',
      url: '/api/agent/repair-tasks/pending?agent=codex'
    });
    const pending = await app.inject({
      method: 'GET',
      url: '/api/agent/repair-tasks/pending?agent=codex',
      headers: agentHeaders
    });
    const claim = await app.inject({
      method: 'POST',
      url: `/api/agent/repair-tasks/${taskId}/claim`,
      headers: agentHeaders,
      payload: { agentRunId: 'run-123' }
    });
    const secondClaim = await app.inject({
      method: 'POST',
      url: `/api/agent/repair-tasks/${taskId}/claim`,
      headers: agentHeaders,
      payload: { agentRunId: 'run-456' }
    });
    const payload = await app.inject({
      method: 'GET',
      url: `/api/agent/repair-tasks/${taskId}/payload`,
      headers: agentHeaders
    });
    const status = await app.inject({
      method: 'POST',
      url: `/api/agent/repair-tasks/${taskId}/status`,
      headers: agentHeaders,
      payload: {
        status: 'failed',
        message: 'Tests failed before a fix could be produced.',
        summary: 'Investigated the failing issue.',
        failureReason: 'Verification command failed.',
        metadata: { command: 'yarn test' }
      }
    });
    const detail = await app.inject({
      method: 'GET',
      url: `/api/repair-tasks/${taskId}`,
      headers
    });

    expect(unauthorized.statusCode).toBe(401);
    expect(pending.statusCode).toBe(200);
    expect(pending.json().tasks).toHaveLength(1);
    expect(pending.json().tasks[0]).toMatchObject({ id: taskId, agent: 'codex', status: 'pending' });
    expect(claim.statusCode).toBe(200);
    expect(claim.json().task).toMatchObject({ id: taskId, status: 'claimed', claimedAt: expect.any(Number) });
    expect(secondClaim.statusCode).toBe(409);
    expect(payload.statusCode).toBe(200);
    expect(payload.json()).toMatchObject({
      task: { id: taskId },
      issue: { id: `${appKey}:js:agent`, message: 'agent repair me' },
      project: { appKey, name: 'Agent Demo', type: 'web' },
      instructions: {
        repoUrl: 'git@github.com:example/agent-demo.git',
        baseBranch: 'main'
      }
    });
    expect(payload.json().events).toHaveLength(1);
    expect(status.statusCode).toBe(200);
    expect(status.json().task).toMatchObject({
      id: taskId,
      status: 'failed',
      summary: 'Investigated the failing issue.',
      failureReason: 'Verification command failed.',
      completedAt: expect.any(Number)
    });
    expect(detail.json().notes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ actor: 'codex', message: 'Repair task claimed by agent.' }),
        expect.objectContaining({ actor: 'codex', message: 'Tests failed before a fix could be produced.' })
      ])
    );

    await app.close();
  });

  it('requires valid agent status updates and keeps issue detail tenant-scoped', async () => {
    const app = createServerApp(createMemoryStore(), { agentToken: 'test-agent-token' });

    const owner = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { email: 'owner@example.com', password: 'secret123' }
    });
    const other = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { email: 'other@example.com', password: 'secret123' }
    });
    const ownerHeaders = { authorization: `Bearer ${owner.json().token}` };
    const otherHeaders = { authorization: `Bearer ${other.json().token}` };

    const createdApp = await app.inject({
      method: 'POST',
      url: '/api/apps',
      headers: ownerHeaders,
      payload: { name: 'Private App', type: 'web' }
    });
    const appKey = createdApp.json().app.appKey;
    await app.inject({
      method: 'POST',
      url: '/api/events/batch',
      payload: {
        appKey,
        events: [
          {
            eventId: 'evt_private_detail',
            appKey,
            platform: 'web',
            type: 'error',
            timestamp: 1710000000000,
            sessionId: 'session-1',
            anonymousId: 'anon-1',
            sdkVersion: '0.1.0',
            errorType: 'js',
            message: 'private detail',
            fingerprint: 'js:private-detail',
            breadcrumbs: []
          }
        ]
      }
    });
    const create = await app.inject({
      method: 'POST',
      url: '/api/repair-tasks',
      headers: ownerHeaders,
      payload: {
        issueId: `${appKey}:js:private-detail`,
        agent: 'hermes',
        repoUrl: 'git@github.com:example/private.git',
        baseBranch: 'main'
      }
    });
    const taskId = create.json().task.id;
    const otherIssueDetail = await app.inject({
      method: 'GET',
      url: `/api/issues/${encodeURIComponent(`${appKey}:js:private-detail`)}`,
      headers: otherHeaders
    });
    const invalidStatus = await app.inject({
      method: 'POST',
      url: `/api/agent/repair-tasks/${taskId}/status`,
      headers: { authorization: 'Bearer test-agent-token' },
      payload: {
        status: 'pending',
        message: 'rewind'
      }
    });

    expect(otherIssueDetail.statusCode).toBe(404);
    expect(invalidStatus.statusCode).toBe(400);

    await app.close();
  });
});

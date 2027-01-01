import { createHash, randomBytes } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createServerApp } from './app';
import { ingestAccess } from './ingest-access';
import { createMemoryStore } from './store';

const secret = randomBytes(32).toString('hex');
const digest = createHash('sha256').update(secret).digest('hex');
const config = JSON.stringify({ web_test: digest });
afterEach(() => { vi.unstubAllEnvs(); });

describe('project ingestion credentials', () => {
  it('retains legacy handling when absent and rejects invalid settings', () => {
    expect(ingestAccess(undefined)('web_test', undefined)).toBe(true);
    for (const raw of ['', '[]', '{}', 'null', 'bad', '{"web_test":"wrong"}']) {
      expect(() => ingestAccess(raw)).toThrow('Invalid HEALTHGUARD_INGEST_KEY_HASHES');
    }
    expect(ingestAccess(config)('web_test', [secret, secret])).toBe(false);
  });

  it('checks the validated batch before storage and keeps other projects unchanged', async () => {
    vi.stubEnv('HEALTHGUARD_INGEST_KEY_HASHES', config);
    const store = createMemoryStore();
    const record = vi.spyOn(store, 'ingestEvents');
    const app = createServerApp(store);
    const post = (appKey: string, token?: string, eventKey = appKey) => app.inject({
      method: 'POST', url: '/api/events/batch',
      headers: token ? { 'x-healthguard-ingest-key': token } : {},
      payload: { appKey, events: [{
        eventId: 'test_' + eventKey, appKey: eventKey, type: 'performance', name: 'load', value: 1,
        platform: 'web', timestamp: Date.now(), sessionId: 's', anonymousId: 'a', sdkVersion: 'test'
      }] }
    });
    for (const token of [undefined, 'web_test', digest, randomBytes(32).toString('hex')]) {
      const reply = await post('web_test', token);
      expect(reply.statusCode).toBe(403);
      expect(reply.body).not.toContain(secret);
    }
    expect((await post('other', undefined, 'web_test')).statusCode).toBe(400);
    expect(record).not.toHaveBeenCalled();
    expect((await post('web_test', secret)).statusCode).toBe(202);
    expect((await post('other')).statusCode).toBe(202);
    expect(record).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(record.mock.calls)).not.toContain(secret);
    await app.close();
  });
});

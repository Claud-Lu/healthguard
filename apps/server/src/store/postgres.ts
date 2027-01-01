import { clientSql, postgresReport, scopedIssue, type Client } from './client-report';
import { isOfflineRequest } from './offline';
import { deviceEventSql } from './devices';
import { deviceShortCode, type DeviceSummary } from '@health-guard/core';
import type { Pool, PoolClient } from 'pg';
import { createPostgresNotifications, ensureNotificationSchema } from '../notifications/store';
import { queueIssueAlert } from '../notifications/service';
import { compareRelease } from './releases';
import { nanoid } from 'nanoid';
import { createHttpFingerprint, httpEventSummary } from '@health-guard/core';
import type { ErrorEvent, HealthGuardEvent, HttpEvent } from '@health-guard/core';
import type { AppRecord, IssueRepairRecord, IssueSummary, Store, UserRecord, OverviewTotals, IssueDetail, IssueQuery, CreateRepairTaskInput, RepairTask, RepairTaskAgent, RepairTaskNote, UpdateRepairTaskInput } from './types';

const TERMINAL_REPAIR_STATUSES = ['closed', 'failed', 'canceled'] as const;


export interface PostgresStoreOptions {
  pool: Pool;
  sessionTtlMs?: number;
}

export async function createPostgresStore(options: PostgresStoreOptions): Promise<Store> {
  const { pool, sessionTtlMs = 7 * 24 * 60 * 60 * 1000 } = options;
  await ensureSchema(pool);
  // Nullable and unbackfilled: historical insertion times are not request receipt times.
  await pool.query('ALTER TABLE events ADD COLUMN IF NOT EXISTS received_at BIGINT');
  await pool.query('CREATE INDEX IF NOT EXISTS idx_events_device_lookup ON events(app_key, timestamp DESC)');
  await pool.query('ALTER TABLE issues ADD COLUMN IF NOT EXISTS repair_record JSONB');
  await pool.query('ALTER TABLE issues ADD COLUMN IF NOT EXISTS archive_record JSONB');
  await ensureNotificationSchema(pool);
  // Configuration-only restarts can preserve existing HTTP issue snapshots verbatim.
  if (process.env.HEALTHGUARD_SKIP_HTTP_BACKFILL !== 'true') await backfillFailedHttpIssues(pool);

  return {
    notifications: createPostgresNotifications(pool),
    async listDevices(query) {
      const { cte, params } = deviceEventSql(query);
      const filters: string[] = [];
      if (query.kind) { params.push(query.kind); filters.push(`kind = $${params.length}`); }
      if (query.search) {
        params.push(query.search.toLowerCase().replace(/^hg-/, ''));
        filters.push(`(POSITION($${params.length} IN LOWER(identity_key)) > 0 OR POSITION($${params.length} IN LOWER(latest->>'model')) > 0)`);
      }
      const filtered = filters.length ? `WHERE ${filters.join(' AND ')}` : '';
      params.push(query.limit ?? 50, query.offset ?? 0);
      const result = await pool.query(`${cte}, grouped AS (
        SELECT identity_key, kind, COUNT(*)::int AS anomaly_count, MIN(timestamp) AS first_seen, MAX(timestamp) AS last_seen,
          MAX(COALESCE(received_at, timestamp)) AS last_reported,
          (ARRAY_AGG(jsonb_build_object('model', payload->'deviceInfo'->>'model', 'system', payload->'deviceInfo'->>'system',
            'latestRelease', NULLIF(TRIM(release), ''), 'sdkVersion', sdk_version, 'lastReportedAt', received_at,
            'deviceId', CASE WHEN kind = 'stable' THEN payload->>'deviceId' ELSE NULL END,
            'source', CASE WHEN kind = 'stable' THEN payload->>'deviceIdSource' ELSE NULL END,
            'scope', CASE WHEN kind = 'stable' THEN payload->>'deviceIdScope' ELSE NULL END)
            ORDER BY COALESCE(received_at, timestamp) DESC, timestamp DESC, event_id DESC))[1] AS latest
        FROM identified GROUP BY identity_key, kind
      ), filtered AS (SELECT * FROM grouped ${filtered}), page AS (
        SELECT identity_key, kind, anomaly_count, first_seen, last_seen, last_reported, latest FROM filtered
        ORDER BY last_seen DESC, identity_key ASC LIMIT $${params.length - 1} OFFSET $${params.length}
      ) SELECT COALESCE((SELECT jsonb_agg(jsonb_build_object('key', identity_key, 'kind', kind,
        'anomalyCount', anomaly_count, 'firstSeenAt', first_seen, 'lastSeenAt', last_seen, 'lastReportedAt', last_reported) || latest
        ORDER BY last_seen DESC, identity_key ASC) FROM page), '[]'::jsonb) AS devices,
        (SELECT COUNT(*)::int FROM filtered) AS total,
        jsonb_build_object('stableDevices', (SELECT COUNT(*)::int FROM grouped WHERE kind = 'stable'),
          'installations', (SELECT COUNT(*)::int FROM grouped WHERE kind = 'installation'),
          'unidentifiedEvents', (SELECT COALESCE(SUM(anomaly_count), 0)::int FROM grouped WHERE kind = 'unknown')) AS totals`, params);
      const row = result.rows[0];
      return { total: Number(row.total), totals: row.totals, devices: (row.devices as DeviceSummary[]).map(device => ({ ...device,
        shortCode: device.deviceId ? deviceShortCode({ deviceId: device.deviceId, deviceIdStatus: 'available', deviceIdSource: device.source, deviceIdScope: device.scope }) : null })) };
    },
    async listDeviceEvents(query) {
      const { cte, params } = deviceEventSql(query);
      params.push(query.key, query.limit ?? 50, query.offset ?? 0);
      const result = await pool.query(`${cte}, matching AS (SELECT * FROM identified WHERE identity_key = $${params.length - 2}), page AS (
        SELECT payload, received_at, timestamp, event_id FROM matching ORDER BY timestamp DESC, event_id ASC LIMIT $${params.length - 1} OFFSET $${params.length}
      ) SELECT (SELECT COUNT(*)::int FROM matching) AS total,
        COALESCE((SELECT jsonb_agg(payload || jsonb_build_object('receivedAt', received_at) ORDER BY timestamp DESC, event_id ASC) FROM page), '[]'::jsonb) AS events`, params);
      return { total: Number(result.rows[0].total), events: result.rows[0].events };
    },
    async createUser(user: UserRecord): Promise<void> {
      await pool.query(
        'INSERT INTO users (id, email, password_hash, created_at) VALUES ($1, $2, $3, $4)',
        [user.id, user.email, user.passwordHash, user.createdAt]
      );
    },

    async findUserByEmail(email: string): Promise<UserRecord | null> {
      const result = await pool.query('SELECT * FROM users WHERE email = $1', [email]);
      if (result.rows.length === 0) return null;
      return rowToUser(result.rows[0]);
    },

    async findUserById(id: string): Promise<UserRecord | null> {
      const result = await pool.query('SELECT * FROM users WHERE id = $1', [id]);
      if (result.rows.length === 0) return null;
      return rowToUser(result.rows[0]);
    },

    async createSession(token: string, userId: string): Promise<void> {
      await pool.query(
        'INSERT INTO sessions (token, user_id, created_at, expires_at) VALUES ($1, $2, EXTRACT(EPOCH FROM NOW()) * 1000, EXTRACT(EPOCH FROM NOW()) * 1000 + $3)',
        [token, userId, sessionTtlMs]
      );
    },

    async findUserBySessionToken(token: string): Promise<UserRecord | null> {
      const result = await pool.query(
        'SELECT u.* FROM users u JOIN sessions s ON u.id = s.user_id WHERE s.token = $1 AND s.expires_at > EXTRACT(EPOCH FROM NOW()) * 1000',
        [token]
      );
      if (result.rows.length === 0) return null;
      return rowToUser(result.rows[0]);
    },

    async createApp(app: AppRecord): Promise<void> {
      await pool.query(
        'INSERT INTO apps (id, name, app_key, type, owner_user_id, created_at) VALUES ($1, $2, $3, $4, $5, $6)',
        [app.id, app.name, app.appKey, app.type, app.ownerUserId, app.createdAt]
      );
    },

    async renameApp(appKey: string, ownerUserId: string, name: string): Promise<AppRecord | null> {
      const result = await pool.query(
        'UPDATE apps SET name = $1 WHERE app_key = $2 AND owner_user_id = $3 RETURNING *',
        [name, appKey, ownerUserId]
      );
      return result.rows[0] ? rowToApp(result.rows[0]) : null;
    },

    async findAppByKey(appKey: string): Promise<AppRecord | null> {
      const result = await pool.query('SELECT * FROM apps WHERE app_key = $1', [appKey]);
      if (result.rows.length === 0) return null;
      return rowToApp(result.rows[0]);
    },

    async listAppsByUser(userId: string): Promise<AppRecord[]> {
      const result = await pool.query(
        'SELECT * FROM apps WHERE owner_user_id = $1 ORDER BY created_at DESC',
        [userId]
      );
      return result.rows.map(rowToApp);
    },

    async ingestEvents(events: HealthGuardEvent[], receivedAt = Date.now()): Promise<void> {
      if (events.length === 0) return;
      const batchIds = new Set<string>();
      events = events.filter((event) => {
        if (batchIds.has(event.eventId)) return false;
        batchIds.add(event.eventId); return true;
      });

      const client = await pool.connect();
      try {
        await client.query('BEGIN');

        // Serialize batches per project, including previously unseen issue fingerprints.
        for (const key of [...new Set(events.map(event => event.appKey))].sort()) {
          await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [key]);
        }
        const notifications = createPostgresNotifications(client);
        const alertApps = new Map<string, AppRecord>();
        for (const key of new Set(events.map(event => event.appKey))) {
          if ((await notifications.getRule(key)).enabled) {
            const result = await client.query('SELECT * FROM apps WHERE app_key = $1', [key]);
            if (result.rows[0]) alertApps.set(key, rowToApp(result.rows[0]));
          }
        }

        // Keep the original payload and event ID. A distinct storage type also
        // excludes diagnostics from detail queries and legacy HTTP backfill.
        const diagnosticIds = new Set(events.filter(isOfflineRequest).map(e => e.eventId));
        const values: unknown[] = [];
        const placeholders: string[] = [];

        for (let i = 0; i < events.length; i++) {
          let payload = events[i];
          if (!diagnosticIds.has(payload.eventId) && payload.type === 'http' && !payload.success) {
            payload = { ...payload, fingerprint: createHttpFingerprint(payload) };
          }

          const offset = i * 14;
          placeholders.push(
            `($${offset + 1}, $${offset + 2}, $${offset + 3}, $${offset + 4}, $${offset + 5}, $${offset + 6}, $${offset + 7}, $${offset + 8}, $${offset + 9}, $${offset + 10}, $${offset + 11}, $${offset + 12}, $${offset + 13}, $${offset + 14})`
          );
          values.push(
            payload.eventId,
            payload.appKey,
            payload.platform,
            diagnosticIds.has(payload.eventId) ? 'offline_diagnostic' : payload.type,
            payload.timestamp,
            payload.sessionId,
            payload.userId ?? null,
            payload.anonymousId,
            payload.release ?? null,
            payload.environment ?? null,
            payload.pageUrl ?? null,
            payload.sdkVersion,
            JSON.stringify(payload),
            receivedAt
          );
        }

        const inserted = await client.query(
          `INSERT INTO events (
            event_id, app_key, platform, type, timestamp, session_id, user_id,
            anonymous_id, release, environment, page_url, sdk_version, payload, received_at
          ) VALUES ${placeholders.join(', ')} ON CONFLICT (event_id) DO NOTHING RETURNING event_id`,
          values
        );

        const insertedIds = new Set(inserted.rows.map((row) => String(row.event_id)));
        for (const event of events) {
          if (!insertedIds.has(event.eventId) || diagnosticIds.has(event.eventId)) continue;
          const alertApp = alertApps.get(event.appKey);
          const fingerprint = event.type === 'error' ? event.fingerprint : event.type === 'http' && !event.success ? createHttpFingerprint(event) : null;
          const issueId = fingerprint ? `${event.appKey}:${fingerprint}` : null;
          const beforeRows = alertApp && issueId ? await client.query('SELECT * FROM issues WHERE id = $1', [issueId]) : null;
          const before = beforeRows?.rows[0] ? rowToIssue(beforeRows.rows[0]) : null;
          if (event.type === 'error') {
            await upsertIssue(client, event as ErrorEvent);
          }
          if (event.type === 'http' && !event.success) {
            const payload = { ...event, fingerprint: createHttpFingerprint(event) } as HttpEvent & { fingerprint: string };
            await upsertHttpIssue(client, payload);
          }
          if (alertApp && issueId) {
            const afterRows = await client.query('SELECT * FROM issues WHERE id = $1', [issueId]);
            if (afterRows.rows[0]) await queueIssueAlert(notifications, alertApp, await notifications.getRule(event.appKey), before, rowToIssue(afterRows.rows[0]), { ...event, receivedAt });
          }
        }

        await client.query('COMMIT');
      } catch (err) {
        try { await client.query('ROLLBACK'); } catch { /* ignore rollback failure */ }
        throw err;
      } finally {
        client.release();
      }
    },

    async getClientReport(query, listed) { return postgresReport(pool, query, listed, rowToIssue); },

    async listIssues(query: IssueQuery = {}): Promise<IssueSummary[]> {
      const {
        appKey,
        platform,
        status = 'open',
        startTime,
        endTime,
        limit = 100,
        offset = 0
      } = query;
      let sql = 'SELECT * FROM issues';
      const params: (string | number)[] = [];
      const conditions: string[] = [];

      if (appKey) {
        conditions.push(`app_key = $${params.length + 1}`);
        params.push(appKey);
      }

      if (platform) {
        conditions.push(`platform_distribution->>$${params.length + 1} IS NOT NULL`);
        params.push(platform);
      }

      addIssueStatusCondition(conditions, status);
      addTimeRangeConditions(conditions, params, 'last_seen_at', startTime, endTime);

      if (conditions.length > 0) {
        sql += ' WHERE ' + conditions.join(' AND ');
      }

      sql += ` ORDER BY last_seen_at DESC LIMIT $${params.length + 1} OFFSET $${params.length + 2}`;
      params.push(limit, offset);

      const result = await pool.query(sql, params);
      return result.rows.map(rowToIssue);
    },

    async getOverview(query: IssueQuery = {}): Promise<OverviewTotals> {
      const { appKey, platform, status = 'open', startTime, endTime } = query;
      let eventSql = 'SELECT COUNT(*)::int as total, COUNT(CASE WHEN type = $1 THEN 1 END)::int as errors, COUNT(CASE WHEN type = $2 AND (payload->>\'success\')::boolean = false THEN 1 END)::int as failed_requests FROM events';
      const eventParams: (string | number)[] = ['error', 'http'];
      const conditions: string[] = [];

      if (appKey) {
        conditions.push(`app_key = $${eventParams.length + 1}`);
        eventParams.push(appKey);
      }

      if (platform) {
        conditions.push(`platform = $${eventParams.length + 1}`);
        eventParams.push(platform);
      }

      addTimeRangeConditions(conditions, eventParams, 'timestamp', startTime, endTime);

      if (conditions.length > 0) {
        eventSql += ' WHERE ' + conditions.join(' AND ');
      }

      const eventResult = await pool.query(eventSql, eventParams);
      const row = eventResult.rows[0];

      let userSql = 'SELECT COUNT(DISTINCT COALESCE(user_id, anonymous_id))::int as affected_users FROM events';
      const userParams: (string | number)[] = [];
      const userConditions: string[] = ["type <> 'offline_diagnostic'"];

      if (appKey) {
        userConditions.push(`app_key = $${userParams.length + 1}`);
        userParams.push(appKey);
      }
      if (platform) {
        userConditions.push(`platform = $${userParams.length + 1}`);
        userParams.push(platform);
      }
      addTimeRangeConditions(userConditions, userParams, 'timestamp', startTime, endTime);
      if (userConditions.length > 0) {
        userSql += ' WHERE ' + userConditions.join(' AND ');
      }

      const userResult = await pool.query(userSql, userParams);

      let issueSql = 'SELECT COUNT(*)::int as issues FROM issues';
      const issueParams: (string | number)[] = [];
      const issueConditions: string[] = [];

      if (appKey) {
        issueConditions.push(`app_key = $${issueParams.length + 1}`);
        issueParams.push(appKey);
      }

      if (platform) {
        issueConditions.push(`platform_distribution->>$${issueParams.length + 1} IS NOT NULL`);
        issueParams.push(platform);
      }
      addIssueStatusCondition(issueConditions, status);
      addTimeRangeConditions(issueConditions, issueParams, 'last_seen_at', startTime, endTime);

      if (issueConditions.length > 0) {
        issueSql += ' WHERE ' + issueConditions.join(' AND ');
      }

      const issueResult = await pool.query(issueSql, issueParams);

      return {
        events: row.total ?? 0,
        errors: row.errors ?? 0,
        failedRequests: row.failed_requests ?? 0,
        affectedUsers: userResult.rows[0]?.affected_users ?? 0,
        issues: issueResult.rows[0]?.issues ?? 0
      };
    },

    async getAppsOverview(appKeys: string[]): Promise<Array<{ appKey: string; totals: OverviewTotals }>> {
      if (appKeys.length === 0) return [];

      const eventSql = `
        SELECT app_key,
               COUNT(*)::int as total,
               COUNT(CASE WHEN type = $1 THEN 1 END)::int as errors,
               COUNT(CASE WHEN type = $2 AND (payload->>'success')::boolean = false THEN 1 END)::int as failed_requests
        FROM events
        WHERE app_key = ANY($3)
        GROUP BY app_key
      `;
      const eventResult = await pool.query(eventSql, ['error', 'http', appKeys]);

      const userSql = `
        SELECT app_key, COUNT(DISTINCT COALESCE(user_id, anonymous_id))::int as affected_users
        FROM events
        WHERE app_key = ANY($1) AND type <> 'offline_diagnostic'
        GROUP BY app_key
      `;
      const userResult = await pool.query(userSql, [appKeys]);

      const issueSql = `
        SELECT app_key, COUNT(*)::int as issues
        FROM issues
        WHERE app_key = ANY($1) AND status <> 'archived' AND archived_at IS NULL
        GROUP BY app_key
      `;
      const issueResult = await pool.query(issueSql, [appKeys]);

      const userMap = new Map<string, number>();
      for (const row of userResult.rows) {
        userMap.set(String(row.app_key), Number(row.affected_users));
      }

      const issueMap = new Map<string, number>();
      for (const row of issueResult.rows) {
        issueMap.set(String(row.app_key), Number(row.issues));
      }

      const totalsMap = new Map<string, OverviewTotals>();
      for (const row of eventResult.rows) {
        const key = String(row.app_key);
        totalsMap.set(key, {
          events: Number(row.total),
          errors: Number(row.errors),
          failedRequests: Number(row.failed_requests),
          affectedUsers: 0,
          issues: 0
        });
      }

      for (const [appKey, totals] of totalsMap) {
        totals.affectedUsers = userMap.get(appKey) ?? 0;
        totals.issues = issueMap.get(appKey) ?? 0;
      }

      return appKeys.map((appKey) => ({
        appKey,
        totals: totalsMap.get(appKey) ?? { events: 0, errors: 0, failedRequests: 0, affectedUsers: 0, issues: 0 }
      }));
    },

    async getIssueDetail(id: string, platform?: string, eventLimit = 50, startTime?: number, endTime?: number, client?: Client): Promise<IssueDetail> {
      const issueResult = await pool.query('SELECT * FROM issues WHERE id = $1', [id]);
      if (issueResult.rows.length === 0) {
        return { issue: null, events: [] };
      }

      const issue = rowToIssue(issueResult.rows[0]);
      const eventType = issue.errorType === 'http' ? 'http' : 'error';

      const fields = client ? `payload, received_at, count(*) OVER ()::int AS n,
        min(timestamp) OVER () AS earliest, first_value(release) OVER (ORDER BY timestamp, event_id) AS first_version`
        : 'payload, received_at';
      let sql = 'SELECT ' + fields + ' FROM events WHERE type = $1 AND app_key = $2 AND payload->>\'fingerprint\' = $3';
      const params: (string | number)[] = [eventType, issue.appKey, issue.fingerprint];

      if (platform) {
        sql += ` AND platform = $${params.length + 1}`;
        params.push(platform);
      }

      if (client) {
        sql += ` AND (${clientSql}) = $${params.length + 1}`;
        params.push(client);
      }
      addTimeRangeConditionsToSql();

      sql += ` ORDER BY timestamp DESC${client ? ', event_id DESC' : ''} LIMIT $${params.length + 1}`;
      params.push(eventLimit);

      const eventResult = await pool.query(sql, params);
      const events = eventResult.rows.map((row) => ({ ...parsePayload(row.payload), receivedAt: row.received_at == null ? null : Number(row.received_at) }));

      const firstRow = eventResult.rows[0];
      const summary = client && firstRow ? scopedIssue(issue, {
        client, count: firstRow.n, first: Number(firstRow.earliest), last: events[0].timestamp,
        firstRelease: firstRow.first_version, release: events[0].release ?? null
      }) : issue;
      return { issue: summary, events };

      function addTimeRangeConditionsToSql(): void {
        if (startTime !== undefined) {
          sql += ` AND timestamp >= $${params.length + 1}`;
          params.push(startTime);
        }
        if (endTime !== undefined) {
          sql += ` AND timestamp <= $${params.length + 1}`;
          params.push(endTime);
        }
      }
    },

    async archiveIssue(id: string, archivedAt: number, note = ''): Promise<IssueSummary | null> {
      const result = await pool.query(
        `UPDATE issues SET archived_at = CASE WHEN archived_at IS NULL THEN $1 ELSE archived_at END,
          archive_record = CASE WHEN archived_at IS NULL THEN $3::jsonb ELSE archive_record END,
          status = 'archived' WHERE id = $2 RETURNING *`,
        [archivedAt, id, JSON.stringify({ note, archivedAt })]
      );
      if (result.rows.length === 0) return null;
      return rowToIssue(result.rows[0]);
    },

    async reopenIssue(id: string): Promise<IssueSummary | null> {
      const result = await pool.query("UPDATE issues SET archived_at = NULL, status = 'open' WHERE id = $1 RETURNING *", [id]);
      if (result.rows.length === 0) return null;
      return rowToIssue(result.rows[0]);
    },

    async markIssueFixed(id: string, fixedInRelease: string): Promise<IssueSummary | null> {
      const result = await pool.query(
        "UPDATE issues SET fixed_in_release = $1, verified_in_release = NULL, archived_at = NULL, status = 'fixed_pending_release' WHERE id = $2 RETURNING *",
        [fixedInRelease, id]
      );
      if (result.rows.length === 0) return null;
      return rowToIssue(result.rows[0]);
    },

    async markIssueVerified(id: string, verifiedInRelease: string): Promise<IssueSummary | null> {
      const result = await pool.query(
        "UPDATE issues SET verified_in_release = $1, archived_at = NULL, status = 'resolved' WHERE id = $2 RETURNING *",
        [verifiedInRelease, id]
      );
      if (result.rows.length === 0) return null;
      return rowToIssue(result.rows[0]);
    },

    async updateIssueRepair(id: string, record: Omit<IssueRepairRecord, 'updatedAt'>, start: boolean, updatedAt: number): Promise<IssueSummary | null> {
      const result = await pool.query(
        `UPDATE issues SET repair_record = COALESCE(repair_record, '{}'::jsonb) || $1::jsonb,
          status = CASE WHEN $2 THEN 'repairing' ELSE status END,
          fixed_in_release = CASE WHEN $2 THEN NULL ELSE fixed_in_release END,
          verified_in_release = CASE WHEN $2 THEN NULL ELSE verified_in_release END,
          archived_at = CASE WHEN $2 THEN NULL ELSE archived_at END
         WHERE id = $3 RETURNING *`,
        [JSON.stringify({ ...record, updatedAt }), start, id]
      );
      return result.rows.length ? rowToIssue(result.rows[0]) : null;
    },

    async setIssueFixPr(id: string, fixPrUrl: string | null): Promise<IssueSummary | null> {
      const result = await pool.query('UPDATE issues SET fix_pr_url = $1 WHERE id = $2 RETURNING *', [fixPrUrl, id]);
      if (result.rows.length === 0) return null;
      return rowToIssue(result.rows[0]);
    },

    async createRepairTask(input: CreateRepairTaskInput): Promise<RepairTask> {
      const client = await pool.connect();
      const taskId = createId('repair');
      const noteId = createId('repair_note');
      try {
        await client.query('BEGIN');
        const taskResult = await client.query(
          `INSERT INTO repair_tasks (
            id, issue_id, app_key, owner_user_id, status, agent, repo_url, base_branch, created_at, updated_at
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
          RETURNING *`,
          [
            taskId,
            input.issueId,
            input.appKey,
            input.ownerUserId,
            'pending',
            input.agent,
            input.repoUrl,
            input.baseBranch,
            input.createdAt,
            input.createdAt
          ]
        );
        await client.query(
          `INSERT INTO repair_task_notes (id, task_id, actor, message, metadata, created_at)
           VALUES ($1, $2, $3, $4, $5, $6)`,
          [noteId, taskId, 'healthguard', 'Repair task created.', null, input.createdAt]
        );
        await client.query('COMMIT');
        return rowToRepairTask(taskResult.rows[0]);
      } catch (err) {
        try { await client.query('ROLLBACK'); } catch { /* ignore rollback failure */ }
        throw err;
      } finally {
        client.release();
      }
    },

    async listRepairTasks(appKey: string, ownerUserId: string): Promise<RepairTask[]> {
      const result = await pool.query(
        'SELECT * FROM repair_tasks WHERE app_key = $1 AND owner_user_id = $2 ORDER BY updated_at DESC',
        [appKey, ownerUserId]
      );
      return result.rows.map(rowToRepairTask);
    },

    async getRepairTaskDetail(id: string, ownerUserId: string): Promise<{ task: RepairTask | null; notes: RepairTaskNote[] }> {
      const taskResult = await pool.query('SELECT * FROM repair_tasks WHERE id = $1 AND owner_user_id = $2', [id, ownerUserId]);
      if (taskResult.rows.length === 0) {
        return { task: null, notes: [] };
      }

      const notesResult = await pool.query('SELECT * FROM repair_task_notes WHERE task_id = $1 ORDER BY created_at ASC', [id]);
      return {
        task: rowToRepairTask(taskResult.rows[0]),
        notes: notesResult.rows.map(rowToRepairTaskNote)
      };
    },

    async getRepairTaskForAgent(id: string): Promise<{ task: RepairTask | null; notes: RepairTaskNote[] }> {
      const taskResult = await pool.query('SELECT * FROM repair_tasks WHERE id = $1', [id]);
      if (taskResult.rows.length === 0) {
        return { task: null, notes: [] };
      }

      const notesResult = await pool.query('SELECT * FROM repair_task_notes WHERE task_id = $1 ORDER BY created_at ASC', [id]);
      return {
        task: rowToRepairTask(taskResult.rows[0]),
        notes: notesResult.rows.map(rowToRepairTaskNote)
      };
    },

    async cancelRepairTask(id: string, ownerUserId: string, canceledAt: number): Promise<RepairTask | null> {
      const existing = await pool.query('SELECT * FROM repair_tasks WHERE id = $1 AND owner_user_id = $2', [id, ownerUserId]);
      if (existing.rows.length === 0) return null;

      const current = rowToRepairTask(existing.rows[0]);
      if (!['pending', 'claimed', 'running'].includes(current.status)) {
        return current;
      }

      const result = await pool.query(
        'UPDATE repair_tasks SET status = $1, updated_at = $2, completed_at = $2 WHERE id = $3 AND owner_user_id = $4 RETURNING *',
        ['canceled', canceledAt, id, ownerUserId]
      );
      await pool.query(
        `INSERT INTO repair_task_notes (id, task_id, actor, message, metadata, created_at)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [createId('repair_note'), id, 'user', 'Repair task canceled.', null, canceledAt]
      );
      return result.rows.length === 0 ? null : rowToRepairTask(result.rows[0]);
    },

    async listPendingRepairTasks(agent?: RepairTaskAgent, limit = 20): Promise<RepairTask[]> {
      const result = agent
        ? await pool.query(
            "SELECT * FROM repair_tasks WHERE status = 'pending' AND agent = $1 ORDER BY created_at ASC LIMIT $2",
            [agent, limit]
          )
        : await pool.query(
            "SELECT * FROM repair_tasks WHERE status = 'pending' ORDER BY created_at ASC LIMIT $1",
            [limit]
          );
      return result.rows.map(rowToRepairTask);
    },

    async claimRepairTask(id: string, agentRunId: string | undefined, claimedAt: number): Promise<RepairTask | null> {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const claimed = await client.query(
          "UPDATE repair_tasks SET status = 'claimed', claimed_at = $2, updated_at = $2 WHERE id = $1 AND status = 'pending' RETURNING *",
          [id, claimedAt]
        );
        if (claimed.rows.length === 0) {
          await client.query('ROLLBACK');
          return null;
        }
        const message = agentRunId ? `Repair task claimed by agent (run ${agentRunId}).` : 'Repair task claimed by agent.';
        await client.query(
          `INSERT INTO repair_task_notes (id, task_id, actor, message, metadata, created_at)
           VALUES ($1, $2, $3, $4, $5, $6)`,
          [createId('repair_note'), id, rowToRepairTask(claimed.rows[0]).agent, message, agentRunId ? { agentRunId } : null, claimedAt]
        );
        await client.query('COMMIT');
        return rowToRepairTask(claimed.rows[0]);
      } catch (err) {
        try { await client.query('ROLLBACK'); } catch { /* ignore rollback failure */ }
        throw err;
      } finally {
        client.release();
      }
    },

    async updateRepairTask(input: UpdateRepairTaskInput): Promise<RepairTask | null> {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const sets: string[] = [];
        const values: unknown[] = [];
        let idx = 1;
        const push = (column: string, value: unknown): void => {
          sets.push(`${column} = $${idx}`);
          values.push(value);
          idx += 1;
        };

        if (input.status !== undefined) push('status', input.status);
        if (input.repairBranch !== undefined) push('repair_branch', input.repairBranch);
        if (input.prUrl !== undefined) push('pr_url', input.prUrl);
        if (input.commitSha !== undefined) push('commit_sha', input.commitSha);
        if (input.summary !== undefined) push('summary', input.summary);
        if (input.failureReason !== undefined) push('failure_reason', input.failureReason);
        push('updated_at', input.updatedAt);
        if (input.status !== undefined && (TERMINAL_REPAIR_STATUSES as readonly string[]).includes(input.status)) {
          push('completed_at', input.completedAt ?? input.updatedAt);
        }

        values.push(input.id);
        const result = await client.query(
          `UPDATE repair_tasks SET ${sets.join(', ')} WHERE id = $${idx} RETURNING *`,
          values
        );
        if (result.rows.length === 0) {
          await client.query('ROLLBACK');
          return null;
        }

        if (input.note) {
          await client.query(
            `INSERT INTO repair_task_notes (id, task_id, actor, message, metadata, created_at)
             VALUES ($1, $2, $3, $4, $5, $6)`,
            [createId('repair_note'), input.id, input.note.actor, input.note.message, input.note.metadata ?? null, input.updatedAt]
          );
        }

        await client.query('COMMIT');
        return rowToRepairTask(result.rows[0]);
      } catch (err) {
        try { await client.query('ROLLBACK'); } catch { /* ignore rollback failure */ }
        throw err;
      } finally {
        client.release();
      }
    },

    async cleanup(retentionDays = 30): Promise<{ deletedEvents: number; deletedSessions: number }> {
      const cutoff = Date.now() - retentionDays * 24 * 60 * 60 * 1000;
      const eventResult = await pool.query('DELETE FROM events WHERE timestamp < $1', [cutoff]);
      const sessionResult = await pool.query('DELETE FROM sessions WHERE expires_at < EXTRACT(EPOCH FROM NOW()) * 1000');
      await pool.query("DELETE FROM notification_jobs WHERE status IN ('sent', 'failed', 'canceled') AND created_at < $1", [Date.now() - 90 * 24 * 60 * 60 * 1000]);
      await pool.query('DELETE FROM notification_cooldowns WHERE next_at < $1', [Date.now()]);
      return {
        deletedEvents: eventResult.rowCount ?? 0,
        deletedSessions: sessionResult.rowCount ?? 0
      };
    }
  };
}

async function ensureSchema(pool: Pool): Promise<void> {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS users (
      id VARCHAR(64) PRIMARY KEY,
      email VARCHAR(255) UNIQUE NOT NULL,
      password_hash VARCHAR(255) NOT NULL,
      created_at BIGINT NOT NULL
    )
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS sessions (
      token VARCHAR(64) PRIMARY KEY,
      user_id VARCHAR(64) NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_at BIGINT NOT NULL DEFAULT EXTRACT(EPOCH FROM NOW()) * 1000,
      expires_at BIGINT NOT NULL DEFAULT EXTRACT(EPOCH FROM NOW()) * 1000 + ${7 * 24 * 60 * 60 * 1000}
    )
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS apps (
      id VARCHAR(64) PRIMARY KEY,
      name VARCHAR(255) NOT NULL,
      app_key VARCHAR(64) UNIQUE NOT NULL,
      type VARCHAR(32) NOT NULL,
      owner_user_id VARCHAR(64) NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_at BIGINT NOT NULL
    )
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS events (
      event_id VARCHAR(64) PRIMARY KEY,
      app_key VARCHAR(64) NOT NULL,
      platform VARCHAR(32) NOT NULL,
      type VARCHAR(32) NOT NULL,
      timestamp BIGINT NOT NULL,
      session_id VARCHAR(64) NOT NULL,
      user_id VARCHAR(64),
      anonymous_id VARCHAR(64) NOT NULL,
      release VARCHAR(255),
      environment VARCHAR(32),
      page_url TEXT,
      sdk_version VARCHAR(32) NOT NULL,
      payload JSONB NOT NULL,
      created_at TIMESTAMP DEFAULT NOW()
    )
  `);

  await pool.query(`
    CREATE INDEX IF NOT EXISTS idx_events_app_key ON events(app_key)
  `);

  await pool.query(`
    CREATE INDEX IF NOT EXISTS idx_events_platform ON events(platform)
  `);

  await pool.query(`
    CREATE INDEX IF NOT EXISTS idx_events_type ON events(type)
  `);

  await pool.query(`
    CREATE INDEX IF NOT EXISTS idx_events_timestamp ON events(timestamp DESC)
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS issues (
      id VARCHAR(255) PRIMARY KEY,
      app_key VARCHAR(64) NOT NULL,
      fingerprint VARCHAR(255) NOT NULL,
      message TEXT NOT NULL,
      error_type VARCHAR(32) NOT NULL,
      event_count INTEGER NOT NULL DEFAULT 0,
      first_seen_at BIGINT NOT NULL,
      last_seen_at BIGINT NOT NULL,
      first_seen_release VARCHAR(255),
      last_seen_release VARCHAR(255),
      fixed_in_release VARCHAR(255),
      verified_in_release VARCHAR(255),
      fix_pr_url TEXT,
      status VARCHAR(32) NOT NULL DEFAULT 'open',
      platform_distribution JSONB NOT NULL DEFAULT '{}',
      archived_at BIGINT
    )
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS repair_tasks (
      id VARCHAR(64) PRIMARY KEY,
      issue_id VARCHAR(255) NOT NULL,
      app_key VARCHAR(64) NOT NULL,
      owner_user_id VARCHAR(64) NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      status VARCHAR(32) NOT NULL,
      agent VARCHAR(32) NOT NULL,
      repo_url TEXT NOT NULL,
      base_branch VARCHAR(255) NOT NULL,
      repair_branch VARCHAR(255),
      pr_url TEXT,
      commit_sha VARCHAR(64),
      summary TEXT,
      failure_reason TEXT,
      created_at BIGINT NOT NULL,
      updated_at BIGINT NOT NULL,
      claimed_at BIGINT,
      completed_at BIGINT
    )
  `);

  await pool.query(`
    CREATE INDEX IF NOT EXISTS idx_repair_tasks_app_key ON repair_tasks(app_key)
  `);

  await pool.query(`
    CREATE INDEX IF NOT EXISTS idx_repair_tasks_owner_user_id ON repair_tasks(owner_user_id)
  `);

  await pool.query(`
    CREATE INDEX IF NOT EXISTS idx_repair_tasks_status ON repair_tasks(status)
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS repair_task_notes (
      id VARCHAR(64) PRIMARY KEY,
      task_id VARCHAR(64) NOT NULL REFERENCES repair_tasks(id) ON DELETE CASCADE,
      actor VARCHAR(32) NOT NULL,
      message TEXT NOT NULL,
      metadata JSONB,
      created_at BIGINT NOT NULL
    )
  `);

  await pool.query(`
    CREATE INDEX IF NOT EXISTS idx_repair_task_notes_task_id ON repair_task_notes(task_id)
  `);

  await pool.query(`
    DO $$ BEGIN
      IF NOT EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_name = 'issues' AND column_name = 'archived_at'
      ) THEN
        ALTER TABLE issues ADD COLUMN archived_at BIGINT;
      END IF;
    END $$;
  `);

  await pool.query(`
    DO $$ BEGIN
      IF NOT EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_name = 'issues' AND column_name = 'first_seen_release'
      ) THEN
        ALTER TABLE issues ADD COLUMN first_seen_release VARCHAR(255);
      END IF;
      IF NOT EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_name = 'issues' AND column_name = 'last_seen_release'
      ) THEN
        ALTER TABLE issues ADD COLUMN last_seen_release VARCHAR(255);
      END IF;
      IF NOT EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_name = 'issues' AND column_name = 'fixed_in_release'
      ) THEN
        ALTER TABLE issues ADD COLUMN fixed_in_release VARCHAR(255);
      END IF;
      IF NOT EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_name = 'issues' AND column_name = 'verified_in_release'
      ) THEN
        ALTER TABLE issues ADD COLUMN verified_in_release VARCHAR(255);
      END IF;
      IF NOT EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_name = 'issues' AND column_name = 'fix_pr_url'
      ) THEN
        ALTER TABLE issues ADD COLUMN fix_pr_url TEXT;
      END IF;
      IF NOT EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_name = 'issues' AND column_name = 'status'
      ) THEN
        ALTER TABLE issues ADD COLUMN status VARCHAR(32) NOT NULL DEFAULT 'open';
      END IF;
    END $$;
  `);

  await pool.query("UPDATE issues SET status = 'archived' WHERE archived_at IS NOT NULL AND status <> 'archived'");

  // Migrate existing sessions table to add expires_at if missing
  await pool.query(`
    DO $$ BEGIN
      IF NOT EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_name = 'sessions' AND column_name = 'expires_at'
      ) THEN
        ALTER TABLE sessions ADD COLUMN expires_at BIGINT NOT NULL DEFAULT EXTRACT(EPOCH FROM NOW()) * 1000 + ${7 * 24 * 60 * 60 * 1000};
      END IF;
    END $$;
  `);
}

async function backfillFailedHttpIssues(pool: Pool): Promise<void> {
  const result = await pool.query(
    `SELECT event_id, app_key, platform, timestamp, payload
     FROM events
     WHERE type = $1 AND (payload->>'success')::boolean = false`,
    ['http']
  );

  const aggregates = new Map<
    string,
    {
      event: HttpEvent & { fingerprint: string };
      count: number;
      firstSeenAt: number;
      firstSeenRelease: string | null;
      lastSeenAt: number;
      platformDistribution: Record<string, number>;
    }
  >();

  for (const row of result.rows) {
    const payload = parsePayload(row.payload);
    if (payload.type !== 'http' || payload.success) {
      continue;
    }

    const fingerprint = payload.fingerprint ?? createHttpFingerprint(payload);
    const event = { ...payload, fingerprint };

    if (payload.fingerprint !== fingerprint) {
      await pool.query('UPDATE events SET payload = $1 WHERE event_id = $2', [JSON.stringify(event), row.event_id]);
    }

    const key = `${event.appKey}:${fingerprint}`;
    const existing = aggregates.get(key);

    if (existing) {
      existing.count += 1;
      if (event.timestamp < existing.firstSeenAt) existing.firstSeenRelease = event.release ?? null;
      existing.firstSeenAt = Math.min(existing.firstSeenAt, event.timestamp);
      if (event.timestamp >= existing.lastSeenAt) existing.event = event;
      existing.lastSeenAt = Math.max(existing.lastSeenAt, event.timestamp);
      existing.platformDistribution[event.platform] = (existing.platformDistribution[event.platform] ?? 0) + 1;
      continue;
    }

    aggregates.set(key, {
      event,
      count: 1,
      firstSeenAt: event.timestamp,
      firstSeenRelease: event.release ?? null,
      lastSeenAt: event.timestamp,
      platformDistribution: { [event.platform]: 1 }
    });
  }

  for (const aggregate of aggregates.values()) {
    await upsertHttpIssueSnapshot(pool, aggregate);
  }
}

async function upsertIssue(poolOrClient: Pool | PoolClient, event: ErrorEvent): Promise<void> {
  const id = `${event.appKey}:${event.fingerprint}`;
  const existing = await poolOrClient.query('SELECT event_count, last_seen_at, platform_distribution, fixed_in_release FROM issues WHERE id = $1', [id]);

  if (existing.rows.length === 0) {
    await poolOrClient.query(
      `INSERT INTO issues (id, app_key, fingerprint, message, error_type, event_count, first_seen_at, last_seen_at, first_seen_release, last_seen_release, platform_distribution, status)
       VALUES ($1, $2, $3, $4, $5, 1, $6, $7, $8, $9, $10, 'open')`,
      [id, event.appKey, event.fingerprint, event.message, event.errorType, event.timestamp, event.timestamp, event.release ?? null, event.release ?? null, JSON.stringify({ [event.platform]: 1 })]
    );
    return;
  }

  const row = existing.rows[0];
  const distribution = (row.platform_distribution as Record<string, number>) ?? {};
  distribution[event.platform] = (distribution[event.platform] ?? 0) + 1;

  await updateIssueRecurrence(poolOrClient, {
    id,
    eventCount: (row.event_count as number) + 1,
    lastSeenAt: Math.max(Number(row.last_seen_at), event.timestamp),
    platformDistribution: distribution,
    fixedInRelease: nullableString(row.fixed_in_release),
    eventRelease: event.release,
    eventTimestamp: event.timestamp,
    message: event.message
  });
}

async function upsertHttpIssue(poolOrClient: Pool | PoolClient, event: HttpEvent & { fingerprint: string }): Promise<void> {
  const id = `${event.appKey}:${event.fingerprint}`;
  const message = httpEventSummary(event);
  const existing = await poolOrClient.query('SELECT event_count, last_seen_at, platform_distribution, fixed_in_release FROM issues WHERE id = $1', [id]);

  if (existing.rows.length === 0) {
    await poolOrClient.query(
      `INSERT INTO issues (id, app_key, fingerprint, message, error_type, event_count, first_seen_at, last_seen_at, first_seen_release, last_seen_release, platform_distribution, status)
       VALUES ($1, $2, $3, $4, $5, 1, $6, $7, $8, $9, $10, 'open')`,
      [id, event.appKey, event.fingerprint, message, 'http', event.timestamp, event.timestamp, event.release ?? null, event.release ?? null, JSON.stringify({ [event.platform]: 1 })]
    );
    return;
  }

  const row = existing.rows[0];
  const distribution = (row.platform_distribution as Record<string, number>) ?? {};
  distribution[event.platform] = (distribution[event.platform] ?? 0) + 1;

  await updateIssueRecurrence(poolOrClient, {
    id,
    eventCount: (row.event_count as number) + 1,
    lastSeenAt: Math.max(Number(row.last_seen_at), event.timestamp),
    platformDistribution: distribution,
    fixedInRelease: nullableString(row.fixed_in_release),
    eventRelease: event.release,
    eventTimestamp: event.timestamp,
    message: httpEventSummary(event)
  });
}

async function upsertHttpIssueSnapshot(
  pool: Pool,
  aggregate: {
    event: HttpEvent & { fingerprint: string };
    count: number;
    firstSeenAt: number;
    firstSeenRelease: string | null;
    lastSeenAt: number;
    platformDistribution: Record<string, number>;
  }
): Promise<void> {
  const { event } = aggregate;
  const id = `${event.appKey}:${event.fingerprint}`;
  const message = httpEventSummary(event);
  // Retention can expire raw events. Only reconstruct missing issues on restart.
  await pool.query(
    `INSERT INTO issues (id, app_key, fingerprint, message, error_type, event_count, first_seen_at, last_seen_at, platform_distribution, first_seen_release, last_seen_release)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) ON CONFLICT (id) DO NOTHING`,
    [
      id,
      event.appKey,
      event.fingerprint,
      message,
      'http',
      aggregate.count,
      aggregate.firstSeenAt,
      aggregate.lastSeenAt,
      JSON.stringify(aggregate.platformDistribution),
      aggregate.firstSeenRelease,
      aggregate.event.release ?? null
    ]
  );
}

async function updateIssueRecurrence(
  poolOrClient: Pool | PoolClient,
  input: {
    id: string;
    eventCount: number;
    lastSeenAt: number;
    platformDistribution: Record<string, number>;
    fixedInRelease: string | null;
    eventRelease?: string;
    eventTimestamp: number;
    message: string;
  }
): Promise<void> {
  if (!input.fixedInRelease || (input.eventRelease && compareRelease(input.eventRelease, input.fixedInRelease) >= 0)) {
    await poolOrClient.query(
      `UPDATE issues
       SET event_count = $1,
           last_seen_at = $2,
           last_seen_release = CASE WHEN $6 >= last_seen_at THEN COALESCE($3, last_seen_release) ELSE last_seen_release END,
           message = CASE WHEN $6 >= last_seen_at THEN $7 ELSE message END,
           platform_distribution = $4,
           archived_at = CASE WHEN status = 'archived' AND archive_record IS NOT NULL THEN archived_at ELSE NULL END,
           status = CASE WHEN status = 'archived' AND archive_record IS NOT NULL THEN 'archived' WHEN status = 'repairing' THEN 'repairing' ELSE 'open' END
       WHERE id = $5`,
      [input.eventCount, input.lastSeenAt, input.eventRelease ?? null, JSON.stringify(input.platformDistribution), input.id, input.eventTimestamp, input.message]
    );
    return;
  }

  await poolOrClient.query(
    `UPDATE issues
     SET event_count = $1,
         last_seen_at = $2,
         last_seen_release = CASE WHEN $6 >= last_seen_at THEN COALESCE($3, last_seen_release) ELSE last_seen_release END,
           message = CASE WHEN $6 >= last_seen_at THEN $7 ELSE message END,
         platform_distribution = $4
     WHERE id = $5`,
    [input.eventCount, input.lastSeenAt, input.eventRelease ?? null, JSON.stringify(input.platformDistribution), input.id, input.eventTimestamp, input.message]
  );
}

function addIssueStatusCondition(conditions: string[], status: IssueQuery['status'] = 'open'): void {
  if (status === 'all') return;
  conditions.push(status === 'archived' ? "(status = 'archived' OR archived_at IS NOT NULL)" : "status <> 'archived' AND archived_at IS NULL");
}

function addTimeRangeConditions(
  conditions: string[],
  params: (string | number)[],
  column: string,
  startTime?: number,
  endTime?: number
): void {
  if (startTime !== undefined) {
    conditions.push(`${column} >= $${params.length + 1}`);
    params.push(startTime);
  }
  if (endTime !== undefined) {
    conditions.push(`${column} <= $${params.length + 1}`);
    params.push(endTime);
  }
}

function parsePayload(payload: unknown): HealthGuardEvent {
  if (typeof payload === 'string') {
    return JSON.parse(payload) as HealthGuardEvent;
  }
  return payload as HealthGuardEvent;
}

function rowToUser(row: Record<string, unknown>): UserRecord {
  return {
    id: String(row.id),
    email: String(row.email),
    passwordHash: String(row.password_hash),
    createdAt: Number(row.created_at)
  };
}

function rowToApp(row: Record<string, unknown>): AppRecord {
  return {
    id: String(row.id),
    name: String(row.name),
    appKey: String(row.app_key),
    type: String(row.type) as AppRecord['type'],
    ownerUserId: String(row.owner_user_id),
    createdAt: Number(row.created_at)
  };
}

function rowToIssue(row: Record<string, unknown>): IssueSummary {
  const archived = row.archived_at !== null && row.archived_at !== undefined;
  const status = archived ? 'archived' : String(row.status ?? 'open') as IssueSummary['status'];
  return {
    id: String(row.id),
    appKey: String(row.app_key),
    fingerprint: String(row.fingerprint),
    message: String(row.message),
    errorType: String(row.error_type) as IssueSummary['errorType'],
    eventCount: Number(row.event_count),
    firstSeenAt: Number(row.first_seen_at),
    lastSeenAt: Number(row.last_seen_at),
    firstSeenRelease: nullableString(row.first_seen_release),
    lastSeenRelease: nullableString(row.last_seen_release),
    fixedInRelease: nullableString(row.fixed_in_release),
    verifiedInRelease: nullableString(row.verified_in_release),
    fixPrUrl: nullableString(row.fix_pr_url),
    repair: (row.repair_record as IssueRepairRecord | null) ?? null,
    archiveRecord: (row.archive_record as IssueSummary['archiveRecord']) ?? null,
    status,
    platformDistribution: (row.platform_distribution as Record<string, number>) ?? {},
    archived,
    archivedAt: row.archived_at === null || row.archived_at === undefined ? null : Number(row.archived_at)
  };
}

function nullableString(value: unknown): string | null {
  return value === null || value === undefined ? null : String(value);
}


function rowToRepairTask(row: Record<string, unknown>): RepairTask {
  return {
    id: String(row.id),
    issueId: String(row.issue_id),
    appKey: String(row.app_key),
    ownerUserId: String(row.owner_user_id),
    status: String(row.status) as RepairTask['status'],
    agent: String(row.agent) as RepairTask['agent'],
    repoUrl: String(row.repo_url),
    baseBranch: String(row.base_branch),
    repairBranch: row.repair_branch === null || row.repair_branch === undefined ? undefined : String(row.repair_branch),
    prUrl: row.pr_url === null || row.pr_url === undefined ? undefined : String(row.pr_url),
    commitSha: row.commit_sha === null || row.commit_sha === undefined ? undefined : String(row.commit_sha),
    summary: row.summary === null || row.summary === undefined ? undefined : String(row.summary),
    failureReason: row.failure_reason === null || row.failure_reason === undefined ? undefined : String(row.failure_reason),
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
    claimedAt: row.claimed_at === null || row.claimed_at === undefined ? undefined : Number(row.claimed_at),
    completedAt: row.completed_at === null || row.completed_at === undefined ? undefined : Number(row.completed_at)
  };
}

function rowToRepairTaskNote(row: Record<string, unknown>): RepairTaskNote {
  return {
    id: String(row.id),
    taskId: String(row.task_id),
    actor: String(row.actor) as RepairTaskNote['actor'],
    message: String(row.message),
    metadata: row.metadata === null || row.metadata === undefined ? undefined : row.metadata as Record<string, unknown>,
    createdAt: Number(row.created_at)
  };
}

function createId(prefix: string): string {
  return `${prefix}_${nanoid(21)}`;
}

import { failureSql, occurrenceMatches, scopeSql, summaryFor } from './scope';
import type { Pool } from 'pg';
import type { IssueQuery, IssueSummary, StoredEvent } from './types';

export const clients = ['browser', 'mac', 'windows', 'other'] as const;
export type Client = typeof clients[number];
export type ClientQuery = IssueQuery & { appKey: string; client?: Client; days: number[] };
export interface ClientStats {
  events: number;
  errors: number;
  failedRequests: number;
  affectedUsers: number;
  trend: number[];
}
export interface Sample {
  client: Client;
  count: number;
  first: number;
  last: number;
  firstRelease: string | null;
  release: string | null;
}
export interface ClientData {
  stats: Record<Client, ClientStats>;
  groups: Map<string, Sample[]>;
  issues: IssueSummary[];
  issueCount: number;
}

export function clientOf(event: StoredEvent): Client | undefined {
  if (event.platform !== 'web') return;
  const context = 'context' in event ? event.context : undefined;
  if (context?.client !== 'electron' && !event.sdkVersion.startsWith('desktop-')) return 'browser';
  return context?.os === 'darwin' ? 'mac' : context?.os === 'win32' ? 'windows' : 'other';
}

// Keep the query and in-memory classification identical, including historical rows.
export const clientSql = `CASE WHEN platform <> 'web' THEN NULL
  WHEN sdk_version LIKE 'desktop-%' OR payload->'context'->>'client' = 'electron'
  THEN CASE payload->'context'->>'os' WHEN 'darwin' THEN 'mac' WHEN 'win32' THEN 'windows' ELSE 'other' END
  ELSE 'browser' END`;

function empty(): ClientData {
  const make = (): ClientStats => ({ events: 0, errors: 0, failedRequests: 0, affectedUsers: 0, trend: Array(7).fill(0) });
  return { stats: { browser: make(), mac: make(), windows: make(), other: make() }, groups: new Map(), issues: [], issueCount: 0 };
}

export function scopedIssue(issue: IssueSummary, group: Sample): IssueSummary {
  return { ...issue, eventCount: group.count, firstSeenAt: group.first, lastSeenAt: group.last,
    firstSeenRelease: group.firstRelease, lastSeenRelease: group.release, platformDistribution: { web: group.count } };
}

export function memoryReport(events: StoredEvent[], issues: Map<string, IssueSummary>, q: ClientQuery, listed: string[]): ClientData {
  const report = empty();
  const visible = new Set(listed);
  const users = new Map(clients.map(c => [c, new Set<string>()]));
  for (const event of events) {
    if (event.appKey !== q.appKey || event.timestamp < (q.startTime ?? 0) || event.timestamp > (q.endTime ?? Infinity)) continue;
    const client = clientOf(event);
    if (!client) continue;
    const stats = report.stats[client];
    stats.events++;
    if ('diagnosticOnly' in event && event.diagnosticOnly) continue;
    users.get(client)!.add(event.userId ?? event.anonymousId);
    if (!('fingerprint' in event) || !occurrenceMatches(event, issues.get(event.appKey + ':' + event.fingerprint), q.status)) continue;
    if (event.type === 'error') stats.errors++;
    else if (event.type === 'http' && !event.success) stats.failedRequests++;
    else continue;
    const bucket = Math.floor((event.timestamp - q.days[0]) / 86400000);
    if (bucket >= 0 && bucket < 7) stats.trend[bucket]++;
    const id = event.appKey + ':' + event.fingerprint;
    if (q.client ? client !== q.client : !visible.has(id)) continue;
    const issue = issues.get(id);
    if (!issue || (issue.errorType === 'http') !== (event.type === 'http')) continue;
    const groups = report.groups.get(id) ?? [];
    let sample = groups.find(g => g.client === client);
    const release = event.release ?? null;
    if (!sample) {
      sample = { client, count: 0, first: event.timestamp, last: event.timestamp, release, firstRelease: release };
      groups.push(sample);
      report.groups.set(id, groups);
    }
    sample.count++;
    if (sample.first > event.timestamp) { sample.first = event.timestamp; sample.firstRelease = release; }
    if (sample.last < event.timestamp) { sample.last = event.timestamp; sample.release = release; }
  }
  for (const [client, ids] of users) report.stats[client].affectedUsers = ids.size;
  if (q.client) {
    report.issueCount = report.groups.size;
    report.issues = Array.from(report.groups, ([id, [g]]) => scopedIssue(summaryFor(issues.get(id)!,q.status), g))
      .sort((a,b) => b.lastSeenAt - a.lastSeenAt || a.id.localeCompare(b.id)).slice(0, 100);
  }
  return report;
}

export async function postgresReport(pool: Pool, q: ClientQuery, listed: string[], toIssue: (row: Record<string, unknown>) => IssueSummary): Promise<ClientData> {
  const report = empty();
  const where = "app_key = $1 AND platform = 'web' AND timestamp BETWEEN $2 AND $3";
  const params = [q.appKey, q.startTime ?? 0, q.endTime ?? Number.MAX_SAFE_INTEGER];
  // Compute membership once per failure. Repeating the correlated lookup
  // for every day can trigger expensive PostgreSQL JIT compilation.
  const totals = await pool.query(`
    WITH classified AS MATERIALIZED (
      SELECT ${clientSql} AS client, type, timestamp, coalesce(user_id,anonymous_id) AS visitor,
        CASE WHEN ${failureSql} THEN ${scopeSql(q.status)} ELSE false END AS counted
      FROM events WHERE ${where}
    )
    SELECT client, count(*)::int AS events,
      count(*) FILTER (WHERE counted AND type='error')::int AS errors,
      count(*) FILTER (WHERE counted AND type='http')::int AS failed,
      count(DISTINCT visitor) FILTER (WHERE type <> 'offline_diagnostic')::int AS users,
      ARRAY[${q.days.map((_,i) => `count(*) FILTER (WHERE counted AND timestamp >= $${4+i}::bigint
        AND timestamp < $${4+i}::bigint + 86400000)::int`).join(',')}] AS trend
    FROM classified GROUP BY client`, [...params, ...q.days]);
  for (const r of totals.rows) {
    report.stats[r.client as Client] = { events: r.events, errors: r.errors, failedRequests: r.failed, affectedUsers: r.users, trend: r.trend };
  }
  if (!q.client && !listed.length) return report;

  // Filter events before ordering or limiting issues. The lifecycle still belongs to the original issue.
  const result = await pool.query(`
    WITH samples AS (
      SELECT app_key, payload->>'fingerprint' AS fp, type, ${clientSql} AS client,
        count(*)::int AS n, min(timestamp) AS earliest, max(timestamp) AS latest,
        (array_agg(release ORDER BY timestamp, event_id))[1] AS first_version,
        (array_agg(release ORDER BY timestamp DESC, event_id DESC))[1] AS version
      FROM events WHERE ${where} AND ${failureSql} AND ${scopeSql(q.status)}
        AND ${q.client ? '(' + clientSql + ') = $4' : "app_key || ':' || (payload->>'fingerprint') = ANY($4::text[])"}
      GROUP BY 1,2,3,4
    )
    SELECT i.*, s.*, count(*) OVER ()::int AS matches FROM samples s
      JOIN issues i ON i.app_key=s.app_key AND i.fingerprint=s.fp AND (i.error_type='http')=(s.type='http')
    ORDER BY latest DESC, i.id ${q.client ? 'LIMIT 100' : ''}`, [...params, q.client ?? listed]);
  for (const r of result.rows) {
    const group: Sample = { client:r.client, count:r.n, first:Number(r.earliest), last:Number(r.latest), firstRelease:r.first_version, release:r.version };
    report.groups.set(r.id, [...(report.groups.get(r.id) ?? []), group]);
    if (q.client) report.issues.push(scopedIssue(summaryFor(toIssue(r),q.status), group));
    report.issueCount = r.matches;
  }
  return report;
}

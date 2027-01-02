import type { IssueQuery, IssueSummary, StoredEvent } from './types';

// An archive closes all occurrences up to the next accepted, non-duplicate
// event. Keep that boundary across later archives, restores and raw retention.
export function snapshot(issue: IssueSummary) {
  return { count: issue.eventCount, platforms: { ...issue.platformDistribution },
    last: issue.lastSeenAt, release: issue.lastSeenRelease, message: issue.message,
    at: issue.archivedAt ?? issue.archiveRecord?.archivedAt ?? 0 };
}

export function occurrenceMatches(e: StoredEvent, issue: IssueSummary | undefined, status: IssueQuery['status']): boolean {
  if (status === 'all') return true;
  const archived = issue?.archived || (e.__hgOrdinal ?? 0) <= (issue?.archiveRecord?.history?.count ?? -1);
  return Boolean(archived) === (status === 'archived');
}

export function summaryFor(issue: IssueSummary, status: IssueQuery['status']): IssueSummary {
  const h = issue.archiveRecord?.history;
  if (!h || status === 'all' || issue.archived) return issue;
  if (status === 'archived') return { ...issue, eventCount: h.count, platformDistribution: h.platforms,
    message: h.message, lastSeenAt: h.last, lastSeenRelease: h.release, historical: true, archivedAt: h.at };
  const platforms = Object.entries(issue.platformDistribution)
    .map(([p,n]) => [p,n - (h.platforms[p] ?? 0)] as const).filter(([,n]) => n > 0);
  return { ...issue, eventCount: issue.eventCount - h.count, platformDistribution: Object.fromEntries(platforms),
    firstSeenAt: h.next, firstSeenRelease: h.nextRelease };
}

export const failureSql = "(type = 'error' OR (type = 'http' AND payload->>'success' = 'false'))";

// Use the primary key (project + fingerprint) and check the event family.
// Unmatched legacy failures remain visible until explicitly archived.
export function scopeSql(status: IssueQuery['status']): string {
  if (status === 'all') return 'TRUE';
  return `${status === 'archived' ? '' : 'NOT '}EXISTS (
    SELECT 1 FROM issues i
    WHERE i.id = events.app_key || ':' || (events.payload->>'fingerprint')
      AND i.app_key = events.app_key AND (i.error_type='http') = (events.type='http')
      AND (i.status='archived' OR i.archived_at IS NOT NULL OR
        coalesce((events.payload->>'__hgOrdinal')::bigint,0) <= (i.archive_record->'history'->>'count')::bigint)
  )`;
}

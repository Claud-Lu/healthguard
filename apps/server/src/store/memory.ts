import { clientOf, memoryReport, scopedIssue, type Client } from './client-report';
import { isOfflineRequest } from './offline';
import { summarizeDevices, matchesDeviceEvent } from './devices';
import { deviceGrouping } from '@health-guard/core';
import { createHttpFingerprint, httpEventSummary } from '@health-guard/core';
import { createMemoryNotifications } from '../notifications/store';
import { queueIssueAlert } from '../notifications/service';
import { compareRelease } from './releases';
import type { ErrorEvent, HealthGuardEvent, HttpEvent } from '@health-guard/core';
import type { StoredEvent, AppRecord, IssueRepairRecord, IssueSummary, Store, UserRecord, OverviewTotals, IssueDetail, IssueQuery, CreateRepairTaskInput, RepairTask, RepairTaskAgent, RepairTaskNote, UpdateRepairTaskInput } from './types';

const TERMINAL_REPAIR_STATUSES = ['closed', 'failed', 'canceled'] as const;

export interface MemoryStoreState {
  users: UserRecord[];
  sessions: Map<string, string>;
  apps: AppRecord[];
  events: StoredEvent[];
  issues: Map<string, IssueSummary>;
  repairTasks: RepairTask[];
  repairTaskNotes: RepairTaskNote[];
}

export function createMemoryStore(): Store {
  const notifications = createMemoryNotifications();
  const acceptedEventIds = new Set<string>();
  const state: MemoryStoreState = {
    users: [],
    sessions: new Map(),
    apps: [],
    events: [],
    issues: new Map(),
    repairTasks: [],
    repairTaskNotes: []
  };

  return {
    notifications,
    async listDevices(query) { return summarizeDevices(state.events, query); },
    async listDeviceEvents(query) {
      const events = state.events.filter(e => matchesDeviceEvent(e, query) && deviceGrouping(e).key === query.key)
        .sort((a, b) => b.timestamp - a.timestamp || a.eventId.localeCompare(b.eventId));
      return { total: events.length, events: events.slice(query.offset ?? 0, (query.offset ?? 0) + (query.limit ?? 50)) };
    },
    async createUser(user: UserRecord): Promise<void> {
      state.users.push(user);
    },

    async findUserByEmail(email: string): Promise<UserRecord | null> {
      return state.users.find((user) => user.email === email) ?? null;
    },

    async findUserById(id: string): Promise<UserRecord | null> {
      return state.users.find((user) => user.id === id) ?? null;
    },

    async createSession(token: string, userId: string): Promise<void> {
      state.sessions.set(token, userId);
    },

    async findUserBySessionToken(token: string): Promise<UserRecord | null> {
      const userId = state.sessions.get(token);
      if (!userId) return null;
      return state.users.find((user) => user.id === userId) ?? null;
    },

    async createApp(app: AppRecord): Promise<void> {
      state.apps.push(app);
    },

    async renameApp(appKey: string, ownerUserId: string, name: string): Promise<AppRecord | null> {
      const record = state.apps.find(app => app.appKey === appKey && app.ownerUserId === ownerUserId);
      if (!record) return null;
      record.name = name;
      return record;
    },

    async findAppByKey(appKey: string): Promise<AppRecord | null> {
      return state.apps.find((record) => record.appKey === appKey) ?? null;
    },

    async listAppsByUser(userId: string): Promise<AppRecord[]> {
      return state.apps
        .filter((record) => record.ownerUserId === userId)
        .sort((left, right) => right.createdAt - left.createdAt);
    },

    async ingestEvents(events: HealthGuardEvent[], receivedAt = Date.now()): Promise<void> {
      for (const event of events) {
        if (acceptedEventIds.has(event.eventId)) continue;
        acceptedEventIds.add(event.eventId);
        if (isOfflineRequest(event)) {
          state.events.push({ ...event, receivedAt, diagnosticOnly: true });
          continue;
        }
        let payload: StoredEvent = { ...event, receivedAt };

        if (event.type === 'http' && !event.success) {
          payload = { ...event, receivedAt, fingerprint: createHttpFingerprint(event) };
        }

        state.events.push(payload);

        const issueId = 'fingerprint' in payload ? `${payload.appKey}:${payload.fingerprint}` : '';
        const before = structuredClone(state.issues.get(issueId) ?? null);

        if (event.type === 'error') {
          aggregateError(state, event);
        }

        if (event.type === 'http' && !event.success) {
          aggregateHttpIssue(state, payload as HttpEvent & { fingerprint: string });
        }
        const after = state.issues.get(issueId);
        const app = state.apps.find(a => a.appKey === event.appKey);
        if (app && after) await queueIssueAlert(notifications, app, await notifications.getRule(app.appKey), before, after, payload);
      }
    },

    async getClientReport(query, listed) { return memoryReport(state.events, state.issues, query, listed); },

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
      return Array.from(state.issues.values())
        .filter((issue) => (appKey ? issue.appKey === appKey : true))
        .filter((issue) => (platform ? (issue.platformDistribution[platform] ?? 0) > 0 : true))
        .filter((issue) => matchesIssueStatus(issue, status))
        .filter((issue) => matchesTimeRange(issue.lastSeenAt, startTime, endTime))
        .sort((left, right) => right.lastSeenAt - left.lastSeenAt)
        .slice(offset, offset + limit);
    },

    async getOverview(query: IssueQuery = {}): Promise<OverviewTotals> {
      const { appKey, platform, status = 'open', startTime, endTime } = query;
      const events = filterEvents(state.events, appKey, platform);
      const issues = Array.from(state.issues.values())
        .filter((issue) => (appKey ? issue.appKey === appKey : true))
        .filter((issue) => (platform ? (issue.platformDistribution[platform] ?? 0) > 0 : true))
        .filter((issue) => matchesIssueStatus(issue, status))
        .filter((issue) => matchesTimeRange(issue.lastSeenAt, startTime, endTime));
      const rangedEvents = events.filter((event) => matchesTimeRange(event.timestamp, startTime, endTime));
      const counted = rangedEvents.filter(e => !e.diagnosticOnly);
      const affectedUsers = new Set(counted.map((event) => event.userId ?? event.anonymousId));

      return {
        events: rangedEvents.length,
        errors: counted.filter((event) => event.type === 'error').length,
        failedRequests: counted.filter((event) => event.type === 'http' && !event.success).length,
        affectedUsers: affectedUsers.size,
        issues: issues.length
      };
    },

    async getAppsOverview(appKeys: string[]): Promise<Array<{ appKey: string; totals: OverviewTotals }>> {
      if (appKeys.length === 0) return [];

      return appKeys.map((appKey) => {
        const events = filterEvents(state.events, appKey);
        const issues = Array.from(state.issues.values()).filter((issue) => issue.appKey === appKey).filter((issue) => !issue.archived);
        const counted = events.filter(e => !e.diagnosticOnly);
        const affectedUsers = new Set(counted.map((event) => event.userId ?? event.anonymousId));

        return {
          appKey,
          totals: {
            events: events.length,
            errors: counted.filter((event) => event.type === 'error').length,
            failedRequests: counted.filter((event) => event.type === 'http' && !event.success).length,
            affectedUsers: affectedUsers.size,
            issues: issues.length
          }
        };
      });
    },

    async getIssueDetail(id: string, platform?: string, eventLimit = 50, startTime?: number, endTime?: number, client?: Client): Promise<IssueDetail> {
      const issue = state.issues.get(id) ?? null;
      if (!issue) {
        return { issue: null, events: [] };
      }
      const eventType = issue.errorType === 'http' ? 'http' : 'error';
      const events = state.events
        .filter((event) => !event.diagnosticOnly && event.type === eventType && event.appKey === issue.appKey && 'fingerprint' in event && event.fingerprint === issue.fingerprint)
        .filter((event) => (platform ? event.platform === platform : true))
        .filter((event) => matchesTimeRange(event.timestamp, startTime, endTime))
        .filter((event) => !client || clientOf(event) === client)
        .sort((left, right) => right.timestamp - left.timestamp || right.eventId.localeCompare(left.eventId));
      const last = events[0], first = events[events.length - 1];
      const summary = client && last ? scopedIssue(issue, {
        client, count: events.length, first: first.timestamp, last: last.timestamp,
        firstRelease: first.release ?? null, release: last.release ?? null
      }) : issue;
      return { issue: summary, events: events.slice(0, eventLimit) };
    },

    async archiveIssue(id: string, archivedAt: number, note = ''): Promise<IssueSummary | null> {
      const issue = state.issues.get(id) ?? null;
      if (!issue) return null;
      if (issue.archived) return issue;
      issue.archiveRecord = { note, archivedAt };
      issue.archived = true;
      issue.archivedAt = archivedAt;
      issue.status = 'archived';
      return issue;
    },

    async reopenIssue(id: string): Promise<IssueSummary | null> {
      const issue = state.issues.get(id) ?? null;
      if (!issue) return null;
      issue.archived = false;
      issue.archivedAt = null;
      issue.status = 'open';
      return issue;
    },

    async markIssueFixed(id: string, fixedInRelease: string): Promise<IssueSummary | null> {
      const issue = state.issues.get(id) ?? null;
      if (!issue) return null;
      issue.fixedInRelease = fixedInRelease;
      issue.verifiedInRelease = null;
      issue.status = 'fixed_pending_release';
      issue.archived = false;
      issue.archivedAt = null;
      return issue;
    },

    async markIssueVerified(id: string, verifiedInRelease: string): Promise<IssueSummary | null> {
      const issue = state.issues.get(id) ?? null;
      if (!issue) return null;
      issue.verifiedInRelease = verifiedInRelease;
      issue.status = 'resolved';
      issue.archived = false;
      issue.archivedAt = null;
      return issue;
    },

    async updateIssueRepair(id: string, record: Omit<IssueRepairRecord, 'updatedAt'>, start: boolean, updatedAt: number): Promise<IssueSummary | null> {
      const issue = state.issues.get(id);
      if (!issue) return null;
      issue.repair = { ...issue.repair, ...record, updatedAt };
      if (start) {
        issue.status = 'repairing';
        issue.fixedInRelease = null;
        issue.verifiedInRelease = null;
        issue.archived = false;
        issue.archivedAt = null;
      }
      return issue;
    },

    async setIssueFixPr(id: string, fixPrUrl: string | null): Promise<IssueSummary | null> {
      const issue = state.issues.get(id) ?? null;
      if (!issue) return null;
      issue.fixPrUrl = fixPrUrl;
      return issue;
    },

    async createRepairTask(input: CreateRepairTaskInput): Promise<RepairTask> {
      const task: RepairTask = {
        id: `repair_${state.repairTasks.length + 1}`,
        issueId: input.issueId,
        appKey: input.appKey,
        ownerUserId: input.ownerUserId,
        status: 'pending',
        agent: input.agent,
        repoUrl: input.repoUrl,
        baseBranch: input.baseBranch,
        createdAt: input.createdAt,
        updatedAt: input.createdAt
      };
      const note: RepairTaskNote = {
        id: `repair_note_${state.repairTaskNotes.length + 1}`,
        taskId: task.id,
        actor: 'healthguard',
        message: 'Repair task created.',
        createdAt: input.createdAt
      };

      state.repairTasks.push(task);
      state.repairTaskNotes.push(note);

      return task;
    },

    async listRepairTasks(appKey: string, ownerUserId: string): Promise<RepairTask[]> {
      return state.repairTasks
        .filter((task) => task.appKey === appKey && task.ownerUserId === ownerUserId)
        .sort((left, right) => right.updatedAt - left.updatedAt);
    },

    async getRepairTaskDetail(id: string, ownerUserId: string): Promise<{ task: RepairTask | null; notes: RepairTaskNote[] }> {
      const task = state.repairTasks.find((record) => record.id === id && record.ownerUserId === ownerUserId) ?? null;
      if (!task) return { task: null, notes: [] };
      const notes = state.repairTaskNotes
        .filter((note) => note.taskId === id)
        .sort((left, right) => left.createdAt - right.createdAt);

      return { task, notes };
    },

    async getRepairTaskForAgent(id: string): Promise<{ task: RepairTask | null; notes: RepairTaskNote[] }> {
      const task = state.repairTasks.find((record) => record.id === id) ?? null;
      if (!task) return { task: null, notes: [] };
      const notes = state.repairTaskNotes
        .filter((note) => note.taskId === id)
        .sort((left, right) => left.createdAt - right.createdAt);

      return { task, notes };
    },

    async cancelRepairTask(id: string, ownerUserId: string, canceledAt: number): Promise<RepairTask | null> {
      const task = state.repairTasks.find((record) => record.id === id && record.ownerUserId === ownerUserId) ?? null;
      if (!task) return null;
      if (!['pending', 'claimed', 'running'].includes(task.status)) return task;

      task.status = 'canceled';
      task.updatedAt = canceledAt;
      task.completedAt = canceledAt;
      state.repairTaskNotes.push({
        id: `repair_note_${state.repairTaskNotes.length + 1}`,
        taskId: task.id,
        actor: 'user',
        message: 'Repair task canceled.',
        createdAt: canceledAt
      });

      return task;
    },

    async listPendingRepairTasks(agent?: RepairTaskAgent, limit = 20): Promise<RepairTask[]> {
      return state.repairTasks
        .filter((task) => task.status === 'pending' && (agent === undefined || task.agent === agent))
        .sort((left, right) => left.createdAt - right.createdAt)
        .slice(0, limit);
    },

    async claimRepairTask(id: string, _agentRunId: string | undefined, claimedAt: number): Promise<RepairTask | null> {
      const task = state.repairTasks.find((record) => record.id === id) ?? null;
      if (!task || task.status !== 'pending') return null;

      task.status = 'claimed';
      task.claimedAt = claimedAt;
      task.updatedAt = claimedAt;
      state.repairTaskNotes.push({
        id: `repair_note_${state.repairTaskNotes.length + 1}`,
        taskId: task.id,
        actor: task.agent,
        message: 'Repair task claimed by agent.',
        createdAt: claimedAt
      });

      return task;
    },

    async updateRepairTask(input: UpdateRepairTaskInput): Promise<RepairTask | null> {
      const task = state.repairTasks.find((record) => record.id === input.id) ?? null;
      if (!task) return null;

      if (input.status !== undefined) task.status = input.status;
      if (input.repairBranch !== undefined) task.repairBranch = input.repairBranch;
      if (input.prUrl !== undefined) task.prUrl = input.prUrl;
      if (input.commitSha !== undefined) task.commitSha = input.commitSha;
      if (input.summary !== undefined) task.summary = input.summary;
      if (input.failureReason !== undefined) task.failureReason = input.failureReason;
      task.updatedAt = input.updatedAt;
      if (input.status !== undefined && (TERMINAL_REPAIR_STATUSES as readonly string[]).includes(input.status)) {
        task.completedAt = input.completedAt ?? input.updatedAt;
      }

      if (input.note) {
        state.repairTaskNotes.push({
          id: `repair_note_${state.repairTaskNotes.length + 1}`,
          taskId: task.id,
          actor: input.note.actor,
          message: input.note.message,
          metadata: input.note.metadata,
          createdAt: input.updatedAt
        });
      }

      return task;
    }
  };
}

function matchesIssueStatus(issue: IssueSummary, status: IssueQuery['status'] = 'open'): boolean {
  if (status === 'all') return true;
  if (status === 'archived') return issue.status === 'archived' || issue.archived;
  return issue.status !== 'archived' && !issue.archived;
}

function matchesTimeRange(timestamp: number, startTime?: number, endTime?: number): boolean {
  if (startTime !== undefined && timestamp < startTime) return false;
  if (endTime !== undefined && timestamp > endTime) return false;
  return true;
}

function aggregateError(state: MemoryStoreState, event: ErrorEvent): void {
  const key = `${event.appKey}:${event.fingerprint}`;
  const existing = state.issues.get(key);

  if (existing) {
    existing.eventCount += 1;
    if (event.timestamp >= existing.lastSeenAt) {
      existing.lastSeenAt = event.timestamp;
      existing.lastSeenRelease = event.release ?? existing.lastSeenRelease;
      existing.message = event.message;
    }
    existing.platformDistribution[event.platform] = (existing.platformDistribution[event.platform] ?? 0) + 1;
    applyRecurrenceStatus(existing, event.release);
    return;
  }

  state.issues.set(key, {
    id: key,
    appKey: event.appKey,
    fingerprint: event.fingerprint,
    message: event.message,
    errorType: event.errorType,
    eventCount: 1,
    firstSeenAt: event.timestamp,
    lastSeenAt: event.timestamp,
    firstSeenRelease: event.release ?? null,
    lastSeenRelease: event.release ?? null,
    fixedInRelease: null,
    verifiedInRelease: null,
    fixPrUrl: null,
    status: 'open',
    platformDistribution: { [event.platform]: 1 },
    archived: false,
    archivedAt: null
  });
}

function aggregateHttpIssue(state: MemoryStoreState, event: HttpEvent & { fingerprint: string }): void {
  const key = `${event.appKey}:${event.fingerprint}`;
  const existing = state.issues.get(key);
  const message = httpEventSummary(event);

  if (existing) {
    existing.eventCount += 1;
    if (event.timestamp >= existing.lastSeenAt) {
      existing.lastSeenAt = event.timestamp;
      existing.lastSeenRelease = event.release ?? existing.lastSeenRelease;
      existing.message = httpEventSummary(event);
    }
    existing.platformDistribution[event.platform] = (existing.platformDistribution[event.platform] ?? 0) + 1;
    applyRecurrenceStatus(existing, event.release);
    return;
  }

  state.issues.set(key, {
    id: key,
    appKey: event.appKey,
    fingerprint: event.fingerprint,
    message,
    errorType: 'http',
    eventCount: 1,
    firstSeenAt: event.timestamp,
    lastSeenAt: event.timestamp,
    firstSeenRelease: event.release ?? null,
    lastSeenRelease: event.release ?? null,
    fixedInRelease: null,
    verifiedInRelease: null,
    fixPrUrl: null,
    status: 'open',
    platformDistribution: { [event.platform]: 1 },
    archived: false,
    archivedAt: null
  });
}

function applyRecurrenceStatus(issue: IssueSummary, release?: string): void {
  if (issue.archived && issue.archiveRecord) return;
  if (!issue.fixedInRelease) {
    if (issue.status !== 'repairing') issue.status = 'open';
    issue.archived = false;
    issue.archivedAt = null;
    return;
  }

  if (release && compareRelease(release, issue.fixedInRelease) >= 0) {
    if (issue.status !== 'repairing') issue.status = 'open';
    issue.archived = false;
    issue.archivedAt = null;
  }
}


function filterEvents(events: StoredEvent[], appKey?: string, platform?: string): StoredEvent[] {
  return events.filter((event) => (appKey ? event.appKey === appKey : true)).filter((event) => (platform ? event.platform === platform : true));
}

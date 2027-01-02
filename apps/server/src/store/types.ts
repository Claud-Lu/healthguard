import type { Client, ClientQuery, ClientData } from './client-report';
import type { DeviceList, ErrorEvent, HealthGuardEvent } from '@health-guard/core';
import type { NotificationStore } from '../notifications/types';

export type AppType = 'web' | 'wechat-miniprogram' | 'alipay-miniprogram' | 'flutter' | 'uni-app' | 'other';

export interface UserRecord {
  id: string;
  email: string;
  passwordHash: string;
  createdAt: number;
}

export interface AppRecord {
  id: string;
  name: string;
  appKey: string;
  type: AppType;
  ownerUserId: string;
  createdAt: number;
}

export interface IssueRepairRecord {
  cause?: string;
  summary?: string;
  commitSha?: string;
  deployment?: string;
  verification?: string;
  updatedAt: number;
}

export interface IssueSummary {
  id: string;
  appKey: string;
  fingerprint: string;
  message: string;
  errorType: ErrorEvent['errorType'] | 'http';
  eventCount: number;
  firstSeenAt: number;
  lastSeenAt: number;
  firstSeenRelease: string | null;
  lastSeenRelease: string | null;
  fixedInRelease: string | null;
  verifiedInRelease: string | null;
  fixPrUrl: string | null;
  repair?: IssueRepairRecord | null;
  status: IssueLifecycleStatus;
  platformDistribution: Record<string, number>;
  archived: boolean;
  archivedAt: number | null;
  historical?: boolean;
  archiveRecord?: { note: string; archivedAt: number; history?: {
    count: number; platforms: Record<string, number>; last: number; release: string | null;
    message: string; at: number; next: number; nextRelease: string | null;
  } } | null;
}

export interface OverviewTotals {
  events: number;
  errors: number;
  failedRequests: number;
  affectedUsers: number;
  issues: number;
}

export type StoredEvent = HealthGuardEvent & { receivedAt?: number | null; diagnosticOnly?: true; __hgOrdinal?: number };

export interface IssueDetail {
  issue: IssueSummary | null;
  events: StoredEvent[];
}

export type RepairTaskStatus = 'pending' | 'claimed' | 'running' | 'pr_created' | 'failed' | 'canceled' | 'closed';
export type RepairTaskAgent = 'hermes' | 'codex' | 'claude-code' | 'manual';
export type IssueLifecycleStatus = 'open' | 'repairing' | 'fixed_pending_release' | 'verifying' | 'resolved' | 'archived';

export interface RepairTask {
  id: string;
  issueId: string;
  appKey: string;
  ownerUserId: string;
  status: RepairTaskStatus;
  agent: RepairTaskAgent;
  repoUrl: string;
  baseBranch: string;
  repairBranch?: string;
  prUrl?: string;
  commitSha?: string;
  summary?: string;
  failureReason?: string;
  createdAt: number;
  updatedAt: number;
  claimedAt?: number;
  completedAt?: number;
}

export interface RepairTaskNote {
  id: string;
  taskId: string;
  actor: 'healthguard' | 'hermes' | 'codex' | 'claude-code' | 'manual' | 'user';
  message: string;
  metadata?: Record<string, unknown>;
  createdAt: number;
}

export interface CreateRepairTaskInput {
  issueId: string;
  appKey: string;
  ownerUserId: string;
  agent: RepairTaskAgent;
  repoUrl: string;
  baseBranch: string;
  createdAt: number;
}

export interface UpdateRepairTaskInput {
  id: string;
  status?: RepairTaskStatus;
  repairBranch?: string;
  prUrl?: string;
  commitSha?: string;
  summary?: string;
  failureReason?: string;
  note?: { actor: RepairTaskNote['actor']; message: string; metadata?: Record<string, unknown> };
  updatedAt: number;
  completedAt?: number;
}

export type IssueStatusFilter = 'open' | 'archived' | 'all';

export interface IssueQuery {
  appKey?: string;
  platform?: string;
  status?: IssueStatusFilter;
  startTime?: number;
  endTime?: number;
  limit?: number;
  offset?: number;
}

export interface DeviceQuery {
  appKey: string;
  platform?: string;
  startTime?: number;
  endTime?: number;
  kind?: 'stable' | 'installation' | 'unknown';
  search?: string;
  key?: string;
  limit?: number;
  offset?: number;
}

export interface Store {
  notifications: NotificationStore;
  listDevices(query: DeviceQuery): Promise<DeviceList>;
  listDeviceEvents(query: DeviceQuery): Promise<{ events: StoredEvent[]; total: number }>;
  createUser(user: UserRecord): Promise<void>;
  findUserByEmail(email: string): Promise<UserRecord | null>;
  findUserById(id: string): Promise<UserRecord | null>;

  createSession(token: string, userId: string): Promise<void>;
  findUserBySessionToken(token: string): Promise<UserRecord | null>;

  createApp(app: AppRecord): Promise<void>;
  renameApp(appKey: string, ownerUserId: string, name: string): Promise<AppRecord | null>;
  findAppByKey(appKey: string): Promise<AppRecord | null>;
  listAppsByUser(userId: string): Promise<AppRecord[]>;

  ingestEvents(events: HealthGuardEvent[], receivedAt?: number): Promise<void>;
  getClientReport(query: ClientQuery, listed: string[]): Promise<ClientData>;
  listIssues(query?: IssueQuery): Promise<IssueSummary[]>;
  getOverview(query?: IssueQuery): Promise<OverviewTotals>;
  getAppsOverview(appKeys: string[], status?: IssueStatusFilter): Promise<Array<{ appKey: string; totals: OverviewTotals }>>;
  getIssueDetail(id: string, platform?: string, eventLimit?: number, startTime?: number, endTime?: number, client?: Client, status?: IssueStatusFilter): Promise<IssueDetail>;
  archiveIssue(id: string, archivedAt: number, note?: string): Promise<IssueSummary | null>;
  reopenIssue(id: string): Promise<IssueSummary | null>;
  markIssueFixed(id: string, fixedInRelease: string): Promise<IssueSummary | null>;
  markIssueVerified(id: string, verifiedInRelease: string): Promise<IssueSummary | null>;
  updateIssueRepair(id: string, record: Omit<IssueRepairRecord, 'updatedAt'>, start: boolean, updatedAt: number): Promise<IssueSummary | null>;
  setIssueFixPr(id: string, fixPrUrl: string | null): Promise<IssueSummary | null>;
  createRepairTask(input: CreateRepairTaskInput): Promise<RepairTask>;
  listRepairTasks(appKey: string, ownerUserId: string): Promise<RepairTask[]>;
  getRepairTaskDetail(id: string, ownerUserId: string): Promise<{ task: RepairTask | null; notes: RepairTaskNote[] }>;
  getRepairTaskForAgent(id: string): Promise<{ task: RepairTask | null; notes: RepairTaskNote[] }>;
  cancelRepairTask(id: string, ownerUserId: string, canceledAt: number): Promise<RepairTask | null>;
  listPendingRepairTasks(agent?: RepairTaskAgent, limit?: number): Promise<RepairTask[]>;
  claimRepairTask(id: string, agentRunId: string | undefined, claimedAt: number): Promise<RepairTask | null>;
  updateRepairTask(input: UpdateRepairTaskInput): Promise<RepairTask | null>;
  cleanup?(retentionDays?: number): Promise<{ deletedEvents: number; deletedSessions: number }>;
}

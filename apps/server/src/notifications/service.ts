import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import nodemailer from 'nodemailer';
import { nanoid } from 'nanoid';
import type { AppRecord, IssueSummary, Store, StoredEvent } from '../store/types';
import { compareRelease } from '../store/releases';
import { issueAlertContent } from './content';
import { isLocalDevelopmentEvent } from './eligibility';
import { alertReason, type NotificationJob, type NotificationRule, type NotificationStore, type SenderConfig } from './types';

export function encryptionKey(value = process.env.HEALTHGUARD_ENCRYPTION_KEY): Buffer | null {
  if (!value) return null;
  const key = Buffer.from(value, 'base64');
  return key.length === 32 ? key : null;
}

export function encryptSecret(password: string, key: Buffer, userId: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(userId));
  const data = Buffer.concat([cipher.update(password, 'utf8'), cipher.final()]);
  return [iv, cipher.getAuthTag(), data].map(b => b.toString('base64')).join('.');
}

export function decryptSecret(value: string, key: Buffer, userId: string): string {
  const [iv, tag, data] = value.split('.').map(s => Buffer.from(s, 'base64'));
  const cipher = createDecipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(userId)); cipher.setAuthTag(tag);
  return Buffer.concat([cipher.update(data), cipher.final()]).toString('utf8');
}

export async function queueIssueAlert(notifications: NotificationStore, app: AppRecord, rule: NotificationRule, before: IssueSummary | null, after: IssueSummary, event: StoredEvent): Promise<void> {
  if (after.archived) return;
  const current = { ...after, eventCount: after.eventCount - (after.archiveRecord?.history?.count ?? 0) };
  const currentReason = alertReason(before, current, rule);
  if (isLocalDevelopmentEvent(event)) {
    // Local events still update shared issues. Preserve first/regression triggers
    // so the next deployed occurrence can alert without relying on a threshold.
    if (currentReason === 'new_issue' || currentReason === 'regression') await notifications.deferLocalTrigger(app.appKey, after.id, currentReason);
    return;
  }
  const pending = await notifications.takeLocalTrigger(after.id);
  const deferred = before?.archived ? null : pending;
  const regressionRelease = !after.fixedInRelease || Boolean(event.release && compareRelease(event.release, after.fixedInRelease) >= 0);
  const deferredEnabled = rule.enabled && (deferred === 'new_issue' ? rule.onNewIssue : deferred === 'regression' && rule.onRegression && after.status === 'open' && regressionRelease);
  if (deferred === 'regression' && rule.enabled && rule.onRegression && !regressionRelease) {
    await notifications.deferLocalTrigger(app.appKey, after.id, deferred);
  }
  const reason = deferredEnabled ? deferred : currentReason;
  if (!reason || !rule.recipients.length || !await notifications.getSender(app.ownerUserId)) return;
  const now = Date.now();
  const { subject, text } = issueAlertContent(app, current, event, reason, process.env.HEALTHGUARD_DASHBOARD_URL, now);
  await notifications.enqueue({ id: nanoid(), ownerUserId: app.ownerUserId, appKey: app.appKey, issueId: after.id, reason, subject, text, eventTimestamp: event.timestamp, receivedAt: event.receivedAt ?? null, recipients: rule.recipients, status: 'pending', error: null, createdAt: now, updatedAt: now }, rule.cooldownMinutes * 60_000);
}

export type SendMail = (sender: SenderConfig, password: string, job: NotificationJob) => Promise<void>;

function publicAddress(address: string): boolean {
  if (isIP(address) === 4) {
    const [a, b] = address.split('.').map(Number);
    return !(a === 0 || a === 10 || a === 127 || a >= 224 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || (a === 198 && (b === 18 || b === 19)));
  }
  // Only globally routable unicast IPv6. This also excludes mapped IPv4 and local ranges.
  return /^[23][0-9a-f]{3}:/i.test(address);
}

export const smtpSendMail: SendMail = async (sender, password, job) => {
  const addresses = await lookup(sender.host, { all: true });
  if (!addresses.length || (process.env.HEALTHGUARD_ALLOW_PRIVATE_SMTP !== 'true' && addresses.some(a => !publicAddress(a.address)))) {
    throw Object.assign(new Error('SMTP host is not allowed'), { code: 'SMTP_HOST_BLOCKED' });
  }
  const transport = nodemailer.createTransport({
    host: addresses[0].address, port: sender.port, secure: sender.secure, requireTLS: !sender.secure,
    tls: { servername: sender.host, minVersion: 'TLSv1.2' },
    auth: { user: sender.username, pass: password },
    connectionTimeout: 10_000, greetingTimeout: 10_000, socketTimeout: 20_000,
    disableFileAccess: true, disableUrlAccess: true, logger: false, debug: false
  });
  try {
    const result = await transport.sendMail({
      from: { name: sender.fromName || 'HealthGuard', address: sender.fromEmail },
      to: job.recipients, subject: job.subject, text: job.text,
      date: new Date(job.sendingStartedAt ?? Date.now()),
      messageId: `<${job.id}@healthguard.local>`
    });
    if (result.rejected?.length) throw Object.assign(new Error('Recipients rejected'), { code: 'PARTIAL_REJECTION' });
  } finally { transport.close(); }
};

export function safeMailError(error: unknown): string {
  const code = (error as { code?: string })?.code;
  if (code === 'EAUTH') return 'SMTP_AUTH_FAILED';
  if (code === 'SMTP_HOST_BLOCKED') return code;
  if (code === 'PARTIAL_REJECTION' || code === 'EENVELOPE') return 'RECIPIENT_REJECTED';
  if (code === 'ETIMEDOUT' || code === 'ESOCKET' || code === 'ECONNECTION' || code === 'EDNS') return 'SMTP_CONNECTION_FAILED';
  return 'SMTP_SEND_FAILED';
}

export function createNotificationWorker(store: Store, key: Buffer | null, sendMail: SendMail = smtpSendMail) {
  let running: Promise<void> | null = null;
  let stopped = false;
  async function processJob(): Promise<void> {
    if (!key || stopped) return;
    const job = await store.notifications.claimJob(Date.now());
    if (!job) return;
    const config = await store.notifications.getSender(job.ownerUserId);
    const rule = await store.notifications.getRule(job.appKey);
    if (!config || (job.reason !== 'test' && !rule.enabled)) {
      await store.notifications.finishJob(job.id, 'canceled', 'NOTIFICATIONS_DISABLED', Date.now()); return;
    }
    try {
      // Use current recipients so removed recipients never receive queued alerts.
      await sendMail(config, decryptSecret(config.passwordEncrypted, key, job.ownerUserId), { ...job, text: `${job.text}\n\n发信处理开始时间 / Delivery processing started (UTC): ${new Date(job.sendingStartedAt ?? job.updatedAt).toISOString()}\n此时间为发信处理开始时间，邮件服务器接受时间见发送记录；不代表进入收件箱。 / This is the delivery-processing start time; SMTP acceptance is shown in delivery history and does not confirm inbox delivery.`, recipients: job.reason === 'test' ? job.recipients : rule.recipients });
      await store.notifications.finishJob(job.id, 'sent', null, Date.now());
    } catch (error) {
      await store.notifications.finishJob(job.id, 'failed', safeMailError(error), Date.now());
    }
  }
  return {
    run() { if (!running) running = processJob().finally(() => { running = null; }); return running; },
    async stop() { stopped = true; await running; }
  };
}

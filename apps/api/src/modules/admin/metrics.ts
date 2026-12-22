import type { EmailStatus } from '@reachinbox/shared';
import { EMAIL_STATUSES } from '@reachinbox/shared';
import type { Queue } from 'bullmq';
import { and, count, eq, inArray, isNull, lt, min } from 'drizzle-orm';
import { env } from '../../config/env.js';
import { db } from '../../db/client.js';
import { emails, outbox } from '../../db/schema.js';
import { STALE_CLAIM_MS } from '../emails/repo.js';
import { getEmailQueue } from '../../queues/emailQueue.js';
import { getMaintenanceQueue } from '../../queues/maintenanceQueue.js';
import { getNotificationQueue } from '../../queues/notificationQueue.js';
import { getSearchQueue } from '../../queues/searchQueue.js';

const JOB_STATES = ['waiting', 'delayed', 'active', 'prioritized', 'failed', 'completed'] as const;

export interface HealthSnapshot {
  emailsByStatus: Record<EmailStatus, number>;
  /** Waiting emails more than STUCK_EMAIL_MINUTES past their time. */
  overdueEmails: number;
  /** `sending` rows whose claim is older than the stale threshold (their worker died). */
  abandonedSends: number;
  outboxPending: number;
  /** Age of the oldest unrelayed outbox entry, 0 when there is none. */
  outboxOldestSeconds: number;
}

/** The numbers both /metrics and the maintenance sweep's alerting look at. */
export async function takeHealthSnapshot(now: Date = new Date()): Promise<HealthSnapshot> {
  const stuckBefore = new Date(now.getTime() - env.STUCK_EMAIL_MINUTES * 60_000);
  const staleBefore = new Date(now.getTime() - STALE_CLAIM_MS);

  const [byStatus, [overdue], [abandoned], [pending]] = await Promise.all([
    db.select({ status: emails.status, total: count() }).from(emails).groupBy(emails.status),
    db
      .select({ total: count() })
      .from(emails)
      .where(
        and(inArray(emails.status, ['scheduled', 'deferred']), lt(emails.scheduledAt, stuckBefore)),
      ),
    db
      .select({ total: count() })
      .from(emails)
      .where(and(eq(emails.status, 'sending'), lt(emails.claimedAt, staleBefore))),
    db
      .select({ total: count(), oldest: min(outbox.createdAt) })
      .from(outbox)
      .where(isNull(outbox.processedAt)),
  ]);

  const emailsByStatus = Object.fromEntries(EMAIL_STATUSES.map((s) => [s, 0])) as Record<
    EmailStatus,
    number
  >;
  for (const row of byStatus) emailsByStatus[row.status] = row.total;

  return {
    emailsByStatus,
    overdueEmails: overdue?.total ?? 0,
    abandonedSends: abandoned?.total ?? 0,
    outboxPending: pending?.total ?? 0,
    outboxOldestSeconds: pending?.oldest
      ? Math.max(0, Math.round((now.getTime() - pending.oldest.getTime()) / 1000))
      : 0,
  };
}

async function queueCounts(queue: Queue): Promise<Record<string, number>> {
  return queue.getJobCounts(...JOB_STATES);
}

/** Prometheus text exposition format, version 0.0.4. */
export async function renderMetrics(): Promise<string> {
  const queues: Array<[string, Queue]> = [
    ['email-send', getEmailQueue()],
    ['notifications', getNotificationQueue()],
    ['search-index', getSearchQueue()],
    ['maintenance', getMaintenanceQueue()],
  ];
  const [snapshot, counts] = await Promise.all([
    takeHealthSnapshot(),
    Promise.all(queues.map(async ([name, queue]) => [name, await queueCounts(queue)] as const)),
  ]);

  const lines: string[] = [];
  const metric = (name: string, help: string, samples: Array<[string, number]>) => {
    lines.push(`# HELP ${name} ${help}`, `# TYPE ${name} gauge`);
    for (const [labels, value] of samples) lines.push(`${name}${labels} ${value}`);
  };

  metric(
    'reachinbox_queue_jobs',
    'BullMQ jobs by queue and state.',
    counts.flatMap(([queue, byState]) =>
      JOB_STATES.map((state): [string, number] => [
        `{queue="${queue}",state="${state}"}`,
        byState[state] ?? 0,
      ]),
    ),
  );
  metric(
    'reachinbox_emails',
    'Emails by status (Postgres).',
    EMAIL_STATUSES.map((status) => [`{status="${status}"}`, snapshot.emailsByStatus[status]]),
  );
  metric(
    'reachinbox_emails_overdue',
    `Waiting emails more than ${env.STUCK_EMAIL_MINUTES} min late.`,
    [['', snapshot.overdueEmails]],
  );
  metric('reachinbox_emails_abandoned_sends', 'Emails in sending whose worker stopped.', [
    ['', snapshot.abandonedSends],
  ]);
  metric('reachinbox_outbox_pending', 'Outbox entries not relayed yet.', [
    ['', snapshot.outboxPending],
  ]);
  metric('reachinbox_outbox_oldest_pending_seconds', 'Age of the oldest pending outbox entry.', [
    ['', snapshot.outboxOldestSeconds],
  ]);
  return `${lines.join('\n')}\n`;
}

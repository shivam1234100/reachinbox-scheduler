import { Worker, type Job } from 'bullmq';
import { eq } from 'drizzle-orm';
import type { Redis } from 'ioredis';
import { env } from '../config/env.js';
import { db } from '../db/client.js';
import { users } from '../db/schema.js';
import { describeError } from '../lib/errors.js';
import { logger } from '../lib/logger.js';
import { takeHealthSnapshot, type HealthSnapshot } from '../modules/admin/metrics.js';
import { deleteEndedSessions } from '../modules/auth/sessions.repo.js';
import { relayPending, type RelaySummary } from '../modules/outbox/relay.js';
import { enqueueOpsAlert } from '../modules/slack/notifier.js';
import { closeRedis, createBullConnection } from '../queues/connection.js';
import {
  MAINTENANCE_QUEUE,
  scheduleNextSweep,
  type MaintenanceJobData,
} from '../queues/maintenanceQueue.js';
import { reconcile, type ReconcileSummary } from './reconcile.js';

/** The same problem alerts admins at most once an hour. */
const OPS_ALERT_EVERY_S = 60 * 60;

export interface SweepResult {
  outbox: RelaySummary | null;
  reconcile: ReconcileSummary | null;
  sessionsDeleted: number | null;
  health: HealthSnapshot;
  problems: Problem[];
}

/** Something that needs a human. `key` names the kind of problem, for alert de-duplication. */
export interface Problem {
  key: string;
  text: string;
}

/** What, in a snapshot, needs a human. Empty when all is well. */
export function findProblems(health: HealthSnapshot, intervalSeconds: number): Problem[] {
  const problems: Problem[] = [];
  if (health.overdueEmails > 0) {
    problems.push({
      key: 'overdue',
      text:
        `${health.overdueEmails} email(s) are more than ${env.STUCK_EMAIL_MINUTES} min past their ` +
        'send time. Is a worker running and able to reach SMTP?',
    });
  }
  if (health.abandonedSends > 0) {
    problems.push({
      key: 'abandoned',
      text: `${health.abandonedSends} email(s) were left in "sending" by a stopped worker.`,
    });
  }
  if (health.outboxPending > 0 && health.outboxOldestSeconds > 2 * intervalSeconds) {
    problems.push({
      key: 'outbox',
      text:
        `${health.outboxPending} campaign(s) are saved but not queued yet (oldest ` +
        `${Math.round(health.outboxOldestSeconds / 60)} min). Is Redis reachable?`,
    });
  }
  if (health.emailsByStatus.uncertain > 0) {
    problems.push({
      key: 'uncertain',
      text:
        `${health.emailsByStatus.uncertain} email(s) have an unknown delivery outcome and wait ` +
        'for a decision (npm run emails:resolve).',
    });
  }
  return problems;
}

/**
 * Tells every admin. An admin is alerted when at least one problem is new to them this hour; the
 * alert then lists everything that is currently wrong.
 */
async function alertAdmins(redis: Redis, problems: Problem[]): Promise<void> {
  const admins = await db.select({ id: users.id }).from(users).where(eq(users.role, 'admin'));
  for (const admin of admins) {
    await enqueueOpsAlert(
      redis,
      {
        userId: admin.id,
        title: 'ReachInbox needs attention',
        lines: problems.map((p) => p.text),
      },
      problems.map((p) => p.key),
      OPS_ALERT_EVERY_S,
    );
  }
}

/**
 * One maintenance sweep. It first schedules the next one, so the chain survives a failure in any
 * step below. Then it repairs (outbox, reconcile), tidies (old sessions) and checks (stuck work).
 * Each step runs even if an earlier one failed; a failed step is itself reported as a problem.
 * When something needs a human it logs at error level and tells every admin on Slack.
 */
export async function runSweep(redis: Redis): Promise<SweepResult> {
  await scheduleNextSweep();
  const problems: Problem[] = [];

  async function step<T>(name: string, run: () => Promise<T>): Promise<T | null> {
    try {
      return await run();
    } catch (err) {
      problems.push({
        key: `step-${name.replace(/\W+/g, '-')}`,
        text: `The ${name} step failed: ${describeError(err)}`,
      });
      return null;
    }
  }

  const outboxSummary = await step('outbox relay', relayPending);
  const reconcileSummary = await step('queue reconcile', () => reconcile({ redis }));
  const sessionsDeleted = await step('session cleanup', deleteEndedSessions);
  const health = await takeHealthSnapshot();
  problems.push(...findProblems(health, env.MAINTENANCE_INTERVAL_SECONDS));

  if (problems.length > 0) {
    logger.error({ problems: problems.map((p) => p.text) }, 'maintenance sweep found problems');
    try {
      await alertAdmins(redis, problems);
    } catch (err) {
      logger.error({ err: describeError(err) }, 'could not queue the ops alert');
    }
  }
  logger.info(
    {
      outboxRelayed: outboxSummary?.relayed,
      reEnqueued: reconcileSummary?.reEnqueued,
      sessionsDeleted,
      problems: problems.length,
    },
    'maintenance sweep done',
  );
  return {
    outbox: outboxSummary,
    reconcile: reconcileSummary,
    sessionsDeleted,
    health,
    problems,
  };
}

export interface MaintenanceWorkerHandle {
  worker: Worker<MaintenanceJobData>;
  close(): Promise<void>;
}

export function createMaintenanceWorker(redis: Redis): MaintenanceWorkerHandle {
  const connection = createBullConnection('reachinbox-worker-maintenance');
  const worker = new Worker<MaintenanceJobData>(
    MAINTENANCE_QUEUE,
    async (_job: Job<MaintenanceJobData>) => {
      await runSweep(redis);
    },
    { connection, prefix: env.QUEUE_PREFIX, concurrency: 1 },
  );
  worker.on('failed', (job, err) =>
    logger.error({ jobId: job?.id, err: describeError(err) }, 'maintenance sweep failed'),
  );
  worker.on('error', (err) =>
    logger.error({ err: describeError(err) }, 'maintenance worker error'),
  );
  return {
    worker,
    async close() {
      await worker.close();
      await closeRedis(connection);
    },
  };
}

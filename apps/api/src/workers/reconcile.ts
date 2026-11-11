import type { Queue } from 'bullmq';
import { and, asc, gt, inArray } from 'drizzle-orm';
import type { Redis } from 'ioredis';
import { randomUUID } from 'node:crypto';
import { db } from '../db/client.js';
import { emails } from '../db/schema.js';
import { logger } from '../lib/logger.js';
import { redisKey } from '../lib/redisKeys.js';
import { STALE_CLAIM_MS } from '../modules/emails/repo.js';
import {
  enqueueEmails,
  getEmailQueue,
  type EmailJobData,
  type EnqueueRow,
} from '../queues/emailQueue.js';

/** Spec section 9.3: one instance reconciles at a time, in batches of 1,000. */
const LOCK_TTL_MS = 120_000;
const BATCH = 1000;
/** How many getJob lookups run at once. */
const LOOKUP_CONCURRENCY = 100;

export interface ReconcileSummary {
  /** Emails looked at (scheduled, deferred, and `sending` with an abandoned claim). */
  checked: number;
  /** Emails whose job was missing or dead and was added again. */
  reEnqueued: number;
  /** The part of reEnqueued that was stuck in `sending` after a crash. */
  recovered: number;
  /** Another instance held the lock, so nothing was done here. */
  skipped: boolean;
}

export interface ReconcileDeps {
  redis: Redis;
  queue?: Queue<EmailJobData>;
  now?: () => number;
}

/** Deletes the lock only if it is still ours, so a slow run never releases someone else's. */
const RELEASE_LOCK = `
if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('DEL', KEYS[1]) end
return 0`;

/** A job in one of these states is finished or gone: it will never send the email. */
const DEAD_STATES = new Set(['completed', 'failed', 'unknown']);

/**
 * Runs ONCE when a worker starts (not on a timer). Postgres says which emails still have to go
 * out; this makes sure each of them has a live job in Redis. It repairs:
 *   - the process died between the DB commit and queue.addBulk (rows without jobs)
 *   - Redis lost jobs from its last second (AOF fsyncs every second)
 *   - a job that ended (completed or failed) while its email is still waiting
 *   - an email stuck in `sending` whose worker died and whose job is gone
 * Job ids are deterministic, so adding a job that already exists is harmless.
 */
export async function reconcile(deps: ReconcileDeps): Promise<ReconcileSummary> {
  const { redis } = deps;
  const queue = deps.queue ?? getEmailQueue();
  const now = deps.now ?? Date.now;
  const lockKey = redisKey('reconcile', 'lock');
  const token = `${process.pid}:${randomUUID()}`;

  const locked = await redis.set(lockKey, token, 'PX', LOCK_TTL_MS, 'NX');
  if (!locked) {
    logger.info('reconcile: another worker holds the lock, skipping');
    return { checked: 0, reEnqueued: 0, recovered: 0, skipped: true };
  }

  const summary: ReconcileSummary = { checked: 0, reEnqueued: 0, recovered: 0, skipped: false };
  try {
    let after: string | undefined;
    for (;;) {
      const page = await db
        .select({
          id: emails.id,
          jobId: emails.jobId,
          status: emails.status,
          scheduledAt: emails.scheduledAt,
          claimedAt: emails.claimedAt,
        })
        .from(emails)
        .where(
          and(
            inArray(emails.status, ['scheduled', 'deferred', 'sending']),
            after ? gt(emails.id, after) : undefined,
          ),
        )
        .orderBy(asc(emails.id))
        .limit(BATCH);
      if (page.length === 0) break;
      after = page[page.length - 1]!.id;

      // A fresh claim belongs to a worker that is (probably) still sending. Leave it alone. If
      // that worker is dead, the claim goes stale and a later run, or BullMQ's stalled-job
      // check, picks it up.
      const candidates = page.filter(
        (row) =>
          row.status !== 'sending' ||
          (row.claimedAt !== null && row.claimedAt.getTime() < now() - STALE_CLAIM_MS),
      );
      summary.checked += candidates.length;

      const missing: EnqueueRow[] = [];
      for (let i = 0; i < candidates.length; i += LOOKUP_CONCURRENCY) {
        const slice = candidates.slice(i, i + LOOKUP_CONCURRENCY);
        const verdicts = await Promise.all(
          slice.map(async (row) => {
            const job = await queue.getJob(row.jobId);
            if (!job) return true;
            if (!DEAD_STATES.has(await job.getState())) return false;
            await job.remove(); // a dead job would block re-adding the same id
            return true;
          }),
        );
        slice.forEach((row, index) => {
          if (!verdicts[index]) return;
          missing.push({ emailId: row.id, jobId: row.jobId, scheduledAt: row.scheduledAt });
          if (row.status === 'sending') summary.recovered += 1;
        });
      }

      if (missing.length > 0) {
        await enqueueEmails(missing, now());
        summary.reEnqueued += missing.length;
      }
    }
  } finally {
    await redis.eval(RELEASE_LOCK, 1, lockKey, token);
  }

  logger.info(
    { checked: summary.checked, reEnqueued: summary.reEnqueued, recovered: summary.recovered },
    'reconcile: done',
  );
  return summary;
}

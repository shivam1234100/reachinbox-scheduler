import { Worker } from 'bullmq';
import { eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { env } from '../src/config/env.js';
import { db } from '../src/db/client.js';
import { emails, type Email } from '../src/db/schema.js';
import { redis } from '../src/lib/redis.js';
import { redisKey } from '../src/lib/redisKeys.js';
import { STALE_CLAIM_MS } from '../src/modules/emails/repo.js';
import { closeRedis, createBullConnection } from '../src/queues/connection.js';
import { EMAIL_QUEUE, enqueueEmails, getEmailQueue } from '../src/queues/emailQueue.js';
import { reconcile } from '../src/workers/reconcile.js';
import {
  closeTestQueues,
  createTestCampaign,
  createTestSender,
  createTestUser,
  insertEmails,
  resetDatabase,
  resetQueue,
  resetRedisKeys,
  waitFor,
} from './helpers.js';

let campaignOf: Awaited<ReturnType<typeof createTestCampaign>>;
const minute = 60_000;

beforeEach(async () => {
  await resetDatabase();
  await resetQueue();
  await resetRedisKeys();
  const user = await createTestUser();
  const sender = await createTestSender();
  campaignOf = await createTestCampaign(user.id, sender.id);
});

afterEach(resetRedisKeys);

afterAll(async () => {
  await resetQueue();
  await resetDatabase();
  await resetRedisKeys();
  await closeTestQueues();
});

const queue = () => getEmailQueue();
const rowsOf = (
  n: number,
  status: Email['status'],
  over: Partial<typeof emails.$inferInsert> = {},
) => insertEmails(campaignOf, n, () => ({ status, ...over }));

describe('boot reconciliation', () => {
  it('re-adds a missing job with the SAME id and delay = max(0, scheduledAt - now)', async () => {
    const now = Date.now();
    const [future, past, deferred] = await Promise.all([
      rowsOf(1, 'scheduled', { scheduledAt: new Date(now + minute) }),
      rowsOf(1, 'scheduled', { scheduledAt: new Date(now - minute) }),
      rowsOf(1, 'deferred', { scheduledAt: new Date(now + 30_000) }),
    ]);

    const summary = await reconcile({ redis });

    expect(summary).toEqual({ checked: 3, reEnqueued: 3, recovered: 0, skipped: false });
    const jobFuture = await queue().getJob(future[0]!.jobId);
    expect(jobFuture!.id).toBe(`email-${future[0]!.id}`);
    expect(jobFuture!.data).toEqual({ emailId: future[0]!.id });
    expect(await jobFuture!.getState()).toBe('delayed');
    expect(Math.abs(jobFuture!.opts.delay! - minute)).toBeLessThan(3000);

    const jobPast = await queue().getJob(past[0]!.jobId);
    expect(jobPast!.opts.delay).toBe(0); // overdue: runs as soon as a worker is there
    expect(await jobPast!.getState()).toBe('waiting');

    expect(await (await queue().getJob(deferred[0]!.jobId))!.getState()).toBe('delayed');
  });

  it('leaves live jobs alone, and a second run finds nothing to do', async () => {
    const [row] = await rowsOf(1, 'scheduled', { scheduledAt: new Date(Date.now() + minute) });
    await enqueueEmails([{ emailId: row!.id, jobId: row!.jobId, scheduledAt: row!.scheduledAt }]);
    const before = await queue().getJob(row!.jobId);

    expect(await reconcile({ redis })).toMatchObject({ checked: 1, reEnqueued: 0 });
    expect((await queue().getJob(row!.jobId))!.timestamp).toBe(before!.timestamp);

    await rowsOf(2, 'scheduled', { scheduledAt: new Date(Date.now() + minute) });
    expect(await reconcile({ redis })).toMatchObject({ reEnqueued: 2 });
    expect(await reconcile({ redis })).toMatchObject({ reEnqueued: 0 }); // idempotent
  });

  it('ignores emails that are already sent or failed', async () => {
    await rowsOf(2, 'sent');
    await rowsOf(2, 'failed');
    expect(await reconcile({ redis })).toMatchObject({ checked: 0, reEnqueued: 0 });
    expect(await queue().getJobCounts()).toMatchObject({ waiting: 0, delayed: 0 });
  });

  it('replaces a job that already finished while its email is still waiting', async () => {
    const [row] = await rowsOf(1, 'scheduled', { scheduledAt: new Date() });
    await enqueueEmails([{ emailId: row!.id, jobId: row!.jobId, scheduledAt: row!.scheduledAt }]);

    // A worker that "completes" the job without touching the email: a completed job for an
    // email that is still scheduled, which would otherwise block re-adding the same id forever.
    const connection = createBullConnection('test-complete');
    const worker = new Worker(EMAIL_QUEUE, async () => 'done', {
      connection,
      prefix: env.QUEUE_PREFIX,
    });
    try {
      await waitFor(
        async () => (await (await queue().getJob(row!.jobId))?.getState()) === 'completed',
        {
          what: 'the job to complete',
        },
      );
    } finally {
      await worker.close();
      await closeRedis(connection);
    }

    const summary = await reconcile({ redis });

    expect(summary).toMatchObject({ checked: 1, reEnqueued: 1 });
    expect(['waiting', 'delayed']).toContain(await (await queue().getJob(row!.jobId))!.getState());
  });

  it('recovers an email stuck in "sending" whose worker died and whose job is gone', async () => {
    const stale = new Date(Date.now() - STALE_CLAIM_MS - minute);
    const [stuck] = await rowsOf(1, 'sending', { claimedAt: stale, attempts: 1 });

    const summary = await reconcile({ redis });

    expect(summary).toEqual({ checked: 1, reEnqueued: 1, recovered: 1, skipped: false });
    const job = await queue().getJob(stuck!.jobId);
    expect(job!.id).toBe(`email-${stuck!.id}`);
    expect(job!.opts.delay).toBe(0); // the processor decides what to do (marker, or take over)
  });

  it('does not touch a fresh claim: that worker is probably still sending', async () => {
    await rowsOf(1, 'sending', { claimedAt: new Date(Date.now() - 10_000) });
    expect(await reconcile({ redis })).toMatchObject({ checked: 0, reEnqueued: 0 });
    expect(await queue().getJobCounts()).toMatchObject({ waiting: 0, delayed: 0 });
  });

  it('does not touch a stale claim whose job is still alive (BullMQ will recover it)', async () => {
    const stale = new Date(Date.now() - STALE_CLAIM_MS - minute);
    const [row] = await rowsOf(1, 'sending', { claimedAt: stale });
    await enqueueEmails([{ emailId: row!.id, jobId: row!.jobId, scheduledAt: new Date() }]);

    expect(await reconcile({ redis })).toMatchObject({ checked: 1, reEnqueued: 0, recovered: 0 });
  });

  it('pages through more than one batch (2,500 emails, batches of 1,000)', async () => {
    await rowsOf(2500, 'scheduled', { scheduledAt: new Date(Date.now() + 10 * minute) });

    const summary = await reconcile({ redis });

    expect(summary).toMatchObject({ checked: 2500, reEnqueued: 2500 });
    expect(await queue().getJobCounts()).toMatchObject({ delayed: 2500 });
  }, 60_000);

  it('only one instance reconciles at a time (it takes a lock)', async () => {
    await rowsOf(5, 'scheduled', { scheduledAt: new Date(Date.now() + minute) });
    await redis.set(redisKey('reconcile', 'lock'), 'another-worker', 'PX', 60_000);

    expect(await reconcile({ redis })).toEqual({
      checked: 0,
      reEnqueued: 0,
      recovered: 0,
      skipped: true,
    });
    expect(await queue().getJobCounts()).toMatchObject({ delayed: 0 });
    expect(await redis.get(redisKey('reconcile', 'lock'))).toBe('another-worker'); // not ours to release
  });

  it('releases its lock when done, so the next boot can reconcile', async () => {
    await reconcile({ redis });
    expect(await redis.exists(redisKey('reconcile', 'lock'))).toBe(0);
  });

  it('two workers booting together enqueue every email exactly once', async () => {
    await rowsOf(40, 'scheduled', { scheduledAt: new Date(Date.now() + minute) });

    const [a, b] = await Promise.all([reconcile({ redis }), reconcile({ redis })]);

    expect(a.reEnqueued + b.reEnqueued).toBe(40);
    expect(await queue().getJobCounts()).toMatchObject({ delayed: 40 });
    const ids = (await db.select({ jobId: emails.jobId }).from(emails)).map((r) => r.jobId);
    for (const id of ids) expect(await queue().getJob(id)).toBeDefined();
  });

  it('puts every job back after Redis lost them (all emails scheduled, queue empty)', async () => {
    const rows = await rowsOf(30, 'scheduled', { scheduledAt: new Date(Date.now() + minute) });
    await enqueueEmails(
      rows.map((r) => ({ emailId: r.id, jobId: r.jobId, scheduledAt: r.scheduledAt })),
    );
    await resetQueue(); // "Redis restarted and its last second of writes was lost"
    expect(await queue().getJobCounts()).toMatchObject({ delayed: 0 });

    await reconcile({ redis });

    expect(await queue().getJobCounts()).toMatchObject({ delayed: 30 });
    expect((await db.select().from(emails).where(eq(emails.status, 'scheduled'))).length).toBe(30);
  });
});

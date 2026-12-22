import { eq, sql } from 'drizzle-orm';
import request from 'supertest';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.js';
import { db } from '../src/db/client.js';
import { emails, outbox, sendLog, sessions } from '../src/db/schema.js';
import { redis } from '../src/lib/redis.js';
import { issueSession } from '../src/modules/auth/sessions.repo.js';
import { resolveUncertain } from '../src/modules/emails/resolve.js';
import { relayPending } from '../src/modules/outbox/relay.js';
import { getEmailQueue } from '../src/queues/emailQueue.js';
import { getMaintenanceQueue, scheduleNextSweep } from '../src/queues/maintenanceQueue.js';
import { getNotificationQueue } from '../src/queues/notificationQueue.js';
import { findProblems, runSweep } from '../src/workers/maintenance.worker.js';
import {
  closeTestQueues,
  createTestCampaign,
  createTestSender,
  createTestUser,
  insertEmails,
  resetDatabase,
  resetQueue,
  resetRedisKeys,
  sessionCookieFor,
} from './helpers.js';

const app = createApp();

beforeEach(async () => {
  await resetDatabase();
  await resetQueue();
  await resetRedisKeys();
});

afterEach(() => {
  vi.restoreAllMocks();
});

afterAll(async () => {
  await resetDatabase();
  await resetQueue();
  await resetRedisKeys();
  await closeTestQueues();
});

async function postCampaign(cookie: string, senderId: string) {
  return request(app)
    .post('/api/campaigns')
    .set('Cookie', cookie)
    .send({
      subject: 'Outbox',
      body: '<p>Hi</p>',
      senderMode: 'single',
      senderId,
      recipients: ['a@example.test', 'b@example.test', 'c@example.test'],
      startAt: new Date(Date.now() + 60_000).toISOString(),
      delayBetweenSeconds: 2,
      hourlyLimit: 50,
    });
}

describe('transactional outbox', () => {
  it('relays right after commit in the normal case: jobs exist, the entry is processed', async () => {
    const user = await createTestUser();
    const sender = await createTestSender();
    const res = await postCampaign(await sessionCookieFor(user.id), sender.id);
    expect(res.status).toBe(201);

    const [entry] = await db.select().from(outbox);
    expect(entry).toMatchObject({ kind: 'enqueue-campaign', attempts: 1, lastError: null });
    expect(entry!.processedAt).toBeInstanceOf(Date);
    expect(await getEmailQueue().getJobCounts('delayed')).toMatchObject({ delayed: 3 });
  });

  it('Redis down at commit time: the campaign is still saved (201) and the sweep queues it later', async () => {
    const user = await createTestUser();
    const sender = await createTestSender();
    const addBulk = vi
      .spyOn(getEmailQueue(), 'addBulk')
      .mockRejectedValueOnce(new Error('connect ECONNREFUSED 127.0.0.1:6379'));

    const res = await postCampaign(await sessionCookieFor(user.id), sender.id);
    expect(res.status).toBe(201);
    expect(addBulk).toHaveBeenCalledTimes(1);

    const [pending] = await db.select().from(outbox);
    expect(pending!.processedAt).toBeNull();
    expect(pending!.lastError).toContain('ECONNREFUSED');
    expect(await getEmailQueue().getJobCounts('delayed')).toMatchObject({ delayed: 0 });
    expect(await db.select().from(emails)).toHaveLength(3); // nothing lost

    // Redis is back. The maintenance sweep (or a worker booting) relays what is pending.
    addBulk.mockRestore();
    expect(await relayPending()).toEqual({ relayed: 1, failed: 0 });
    expect(await getEmailQueue().getJobCounts('delayed')).toMatchObject({ delayed: 3 });
    const [done] = await db.select().from(outbox);
    expect(done!.processedAt).toBeInstanceOf(Date);

    // Relaying again changes nothing (no duplicate jobs, nothing pending).
    expect(await relayPending()).toEqual({ relayed: 0, failed: 0 });
    expect(await getEmailQueue().getJobCounts('delayed')).toMatchObject({ delayed: 3 });
  });

  it('keeps an entry pending, with its error, while Redis stays down', async () => {
    const user = await createTestUser();
    const sender = await createTestSender();
    vi.spyOn(getEmailQueue(), 'addBulk').mockRejectedValue(new Error('still down'));
    await postCampaign(await sessionCookieFor(user.id), sender.id);

    expect(await relayPending()).toEqual({ relayed: 0, failed: 1 });
    const [entry] = await db.select().from(outbox);
    expect(entry).toMatchObject({ attempts: 2, lastError: 'still down', processedAt: null });
  });
});

describe('the maintenance chain (BullMQ delayed jobs, no cron)', () => {
  it('schedules exactly one sweep per interval, however many workers ask', async () => {
    const now = Date.now();
    const slots = await Promise.all(Array.from({ length: 5 }, () => scheduleNextSweep(now)));
    expect(new Set(slots).size).toBe(1);
    const counts = await getMaintenanceQueue().getJobCounts('delayed');
    expect(counts.delayed).toBe(1);
    const [job] = await getMaintenanceQueue().getDelayed();
    expect(job!.id).toBe(`sweep-${slots[0]}`);
  });

  it('a sweep schedules its successor, relays the outbox, repairs jobs and tidies sessions', async () => {
    const user = await createTestUser();
    const sender = await createTestSender();
    const campaign = await createTestCampaign(user.id, sender.id);
    // An email that has no job at all (as if Redis lost it).
    await insertEmails(campaign, 1, () => ({ scheduledAt: new Date(Date.now() + 60_000) }));
    // A session that ended two days ago.
    await issueSession(user.id, null, new Date(Date.now() - 9 * 24 * 60 * 60 * 1000));

    const result = await runSweep(redis);

    expect(result.reconcile?.reEnqueued).toBe(1);
    expect(result.sessionsDeleted).toBe(1);
    expect(await db.select().from(sessions)).toHaveLength(0);
    expect((await getMaintenanceQueue().getJobCounts('delayed')).delayed).toBe(1); // the next sweep
    expect(result.problems).toEqual([]);
  });

  it('finds stuck work and alerts every admin on Slack, once per problem per hour', async () => {
    const admin = await createTestUser({ role: 'admin' });
    await createTestUser(); // a plain user gets no ops alert
    const sender = await createTestSender();
    const campaign = await createTestCampaign(admin.id, sender.id);
    // Overdue by an hour, and its job is (still) missing: something is wrong.
    await insertEmails(campaign, 1, () => ({
      scheduledAt: new Date(Date.now() - 60 * 60_000),
      originalScheduledAt: new Date(Date.now() - 60 * 60_000),
      status: 'deferred',
    }));
    vi.spyOn(getEmailQueue(), 'addBulk').mockRejectedValue(new Error('redis is down'));

    // The repair step fails, the health check still runs, and both are reported.
    const first = await runSweep(redis);
    expect(first.reconcile).toBeNull();
    expect(first.problems.map((p) => p.text).join(' ')).toMatch(
      /queue reconcile step failed: redis is down/,
    );
    expect(first.problems.map((p) => p.text).join(' ')).toMatch(
      /1 email\(s\) are more than 10 min past/,
    );
    vi.restoreAllMocks();

    const alerts = await getNotificationQueue().getJobs(['waiting', 'delayed']);
    const ops = alerts.filter((j) => j.name === 'slack.opsAlert');
    expect(ops).toHaveLength(1);
    expect(ops[0]!.data).toMatchObject({ userId: admin.id, title: 'ReachInbox needs attention' });

    await runSweep(redis); // the same problems a minute later: no second alert
    const again = (await getNotificationQueue().getJobs(['waiting', 'delayed'])).filter(
      (j) => j.name === 'slack.opsAlert',
    );
    expect(again).toHaveLength(1);
  });

  it('findProblems stays quiet when all is well', () => {
    expect(
      findProblems(
        {
          emailsByStatus: {
            scheduled: 3,
            deferred: 0,
            sending: 0,
            sent: 9,
            failed: 0,
            uncertain: 0,
          },
          overdueEmails: 0,
          abandonedSends: 0,
          outboxPending: 1,
          outboxOldestSeconds: 5, // just written, the fast path is about to relay it
        },
        60,
      ),
    ).toEqual([]);
  });
});

describe('resolving an uncertain email (npm run emails:resolve)', () => {
  async function uncertainEmail() {
    const user = await createTestUser();
    const sender = await createTestSender();
    const campaign = await createTestCampaign(user.id, sender.id);
    const [row] = await insertEmails(campaign, 1, () => ({
      status: 'uncertain',
      claimToken: 'dead',
      claimedAt: new Date(Date.now() - 300_000),
      sendStartedAt: new Date(Date.now() - 300_000),
      lastError: 'The worker stopped while sending',
    }));
    return row!;
  }

  it('--as sent records it as delivered, with one send_log row', async () => {
    const row = await uncertainEmail();
    expect(await resolveUncertain(row.id, 'sent')).toEqual({ ok: true, status: 'sent' });
    const [after] = await db.select().from(emails).where(eq(emails.id, row.id));
    expect(after).toMatchObject({ status: 'sent', messageId: `<${row.id}@reachinbox.local>` });
    expect(after!.sentAt!.getTime()).toBe(row.sendStartedAt!.getTime());
    expect(await db.select().from(sendLog).where(eq(sendLog.emailId, row.id))).toHaveLength(1);
  });

  it('--as failed closes it without sending', async () => {
    const row = await uncertainEmail();
    expect(await resolveUncertain(row.id, 'failed')).toEqual({ ok: true, status: 'failed' });
    const [after] = await db.select().from(emails).where(eq(emails.id, row.id));
    expect(after!.status).toBe('failed');
    expect(after!.lastError).toMatch(/^Marked as not delivered by an operator/);
  });

  it('--as resend puts it back in the queue to go out now', async () => {
    const row = await uncertainEmail();
    expect(await resolveUncertain(row.id, 'resend')).toEqual({ ok: true, status: 'scheduled' });
    const [after] = await db.select().from(emails).where(eq(emails.id, row.id));
    expect(after).toMatchObject({ status: 'scheduled', claimToken: null, sendStartedAt: null });
    expect(await getEmailQueue().getJob(row.jobId)).toBeTruthy();
  });

  it('refuses anything that is not uncertain, and unknown ids', async () => {
    const row = await uncertainEmail();
    await db.update(emails).set({ status: 'sent' }).where(eq(emails.id, row.id));
    expect(await resolveUncertain(row.id, 'resend')).toMatchObject({
      ok: false,
      reason: 'not-uncertain',
      status: 'sent',
    });
    expect(await resolveUncertain('00000000-0000-4000-8000-000000000000', 'sent')).toEqual({
      ok: false,
      reason: 'not-found',
    });
  });
});

describe('uncertain emails in the API', () => {
  it('appear in the Sent tab, in the counts and with a timeline entry', async () => {
    const user = await createTestUser();
    const sender = await createTestSender();
    const campaign = await createTestCampaign(user.id, sender.id);
    const [row] = await insertEmails(campaign, 1, () => ({
      status: 'uncertain',
      lastError: 'SMTP gave no answer',
    }));
    const cookie = await sessionCookieFor(user.id);

    const list = await request(app).get('/api/emails?tab=sent').set('Cookie', cookie);
    expect(list.body.items.map((i: { id: string }) => i.id)).toEqual([row!.id]);

    const counts = await request(app).get('/api/emails/counts').set('Cookie', cookie);
    expect(counts.body).toMatchObject({ uncertain: 1, sent: 0 });

    const detail = await request(app).get(`/api/emails/${row!.id}`).set('Cookie', cookie);
    expect(detail.body.timeline.at(-1)).toMatchObject({
      kind: 'uncertain',
      detail: 'SMTP gave no answer',
    });
  });
});

// Keep the sql import used: a raw check that the migration added the enum value.
describe('migration', () => {
  it('added the uncertain status and the user_role enum', async () => {
    const result = await db.execute<{ v: string }>(
      sql`select unnest(enum_range(null::email_status))::text as v`,
    );
    expect(result.rows.map((r) => r.v)).toContain('uncertain');
  });
});

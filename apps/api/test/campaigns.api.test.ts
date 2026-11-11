import { asc, eq } from 'drizzle-orm';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { db } from '../src/db/client.js';
import { campaigns, emails } from '../src/db/schema.js';
import { getEmailQueue } from '../src/queues/emailQueue.js';
import {
  closeTestQueues,
  createTestSender,
  createTestUser,
  resetDatabase,
  resetQueue,
  sessionCookieFor,
} from './helpers.js';

const app = createApp();
const FUTURE = () => new Date(Date.now() + 60_000).toISOString();

const body = (over: Record<string, unknown> = {}) => ({
  subject: 'Quick question about Q1 hiring',
  body: 'Hi there,\n\nI noticed…',
  senderMode: 'rotate',
  senderId: null,
  recipients: ['a@x.com', 'b@y.com', 'c@z.com'],
  startAt: FUTURE(),
  delayBetweenSeconds: 5,
  hourlyLimit: 100,
  ...over,
});

let cookie: string;
let userId: string;

beforeAll(async () => {
  await resetDatabase();
  await resetQueue();
});

beforeEach(async () => {
  await resetDatabase();
  await resetQueue();
  const user = await createTestUser();
  userId = user.id;
  cookie = await sessionCookieFor(user.id);
});

afterAll(async () => {
  await resetQueue();
  await resetDatabase();
  await closeTestQueues();
});

const post = (payload: unknown, headers: Record<string, string> = {}, who = cookie) =>
  request(app)
    .post('/api/campaigns')
    .set('Cookie', who)
    .set(headers)
    .send(payload as object);

describe('authentication', () => {
  it.each([
    ['POST', '/api/campaigns'],
    ['GET', '/api/campaigns/6f1c2b8e-0000-4000-8000-000000000001'],
    ['GET', '/api/senders'],
    ['GET', '/api/config'],
  ])('%s %s needs a session', async (method, path) => {
    const res = await request(app)[method.toLowerCase() as 'get' | 'post'](path);
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('UNAUTHORIZED');
  });
});

describe('GET /api/config and /api/senders', () => {
  it('returns the limits straight from the server config', async () => {
    const res = await request(app).get('/api/config').set('Cookie', cookie);
    expect(res.body).toEqual({
      maxEmailsPerHour: 200,
      minDelayBetweenSendsMs: 1000,
      maxRecipients: 50,
      bullBoardPath: '/admin/queues',
    });
  });

  it('lists active senders with id, label and email only, never credentials', async () => {
    const active = await createTestSender({ label: 'Active one' });
    await createTestSender({ label: 'Inactive', isActive: false });
    const res = await request(app).get('/api/senders').set('Cookie', cookie);

    expect(res.body).toEqual([{ id: active.id, label: 'Active one', email: active.email }]);
    const text = JSON.stringify(res.body);
    expect(text).not.toMatch(/smtp|pass|enc/i);
  });
});

describe('POST /api/campaigns validation', () => {
  beforeEach(async () => {
    await createTestSender();
  });

  it('answers with the documented error shape', async () => {
    const res = await post(body({ subject: '' }));
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
    expect(res.body.error.message).toBeTypeOf('string');
    expect(Array.isArray(res.body.error.details)).toBe(true);
  });

  it.each([
    ['empty subject', { subject: '' }],
    ['no recipients', { recipients: [] }],
    ['an invalid address', { recipients: ['a@x.com', 'nope'] }],
    ['hourly limit above the server maximum', { hourlyLimit: 201 }],
    ['hourly limit of zero', { hourlyLimit: 0 }],
    ['a negative delay', { delayBetweenSeconds: -1 }],
    ['a start time without an offset', { startAt: '2026-11-12T10:00:00' }],
    ['single mode without a sender', { senderMode: 'single', senderId: null }],
    [
      'too many unique recipients',
      { recipients: Array.from({ length: 51 }, (_, i) => `u${i}@x.com`) },
    ],
  ])('rejects %s and saves nothing', async (_name, over) => {
    const res = await post(body(over));
    expect(res.status).toBe(400);
    expect(await db.select().from(campaigns)).toHaveLength(0);
    expect(await getEmailQueue().getJobCounts()).toMatchObject({ waiting: 0, delayed: 0 });
  });

  it('rejects malformed JSON', async () => {
    const res = await request(app)
      .post('/api/campaigns')
      .set('Cookie', cookie)
      .set('Content-Type', 'application/json')
      .send('{bad');
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('INVALID_JSON');
  });

  it('rejects an oversized body with 413', async () => {
    const res = await post(body({ body: 'x'.repeat(1_200_000) }));
    expect(res.status).toBe(413);
    expect(res.body.error.code).toBe('PAYLOAD_TOO_LARGE');
  });

  it('rejects an empty Idempotency-Key', async () => {
    const res = await post(body(), { 'Idempotency-Key': '   ' });
    expect(res.status).toBe(400);
  });
});

describe('POST /api/campaigns scheduling', () => {
  it('stores the campaign and one scheduled email per unique recipient, then queues them', async () => {
    const [s1, s2] = [await createTestSender(), await createTestSender()];
    const startAt = new Date(Date.now() + 60_000);
    const res = await post(
      body({
        recipients: ['A@x.com', ' a@x.com', 'b@y.com', 'c@z.com', 'D@w.com'],
        startAt: startAt.toISOString(),
        delayBetweenSeconds: 5,
        hourlyLimit: 42,
      }),
    );

    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ totalScheduled: 4, duplicatesRemoved: 1 });
    expect(res.body.firstScheduledAt).toBe(startAt.toISOString());
    expect(res.body.lastScheduledAt).toBe(new Date(startAt.getTime() + 3 * 5000).toISOString());

    const [campaign] = await db.select().from(campaigns);
    expect(campaign).toMatchObject({
      id: res.body.campaignId,
      userId,
      subject: 'Quick question about Q1 hiring',
      senderMode: 'rotate',
      senderId: null,
      delayBetweenMs: 5000,
      hourlyLimit: 42,
      totalRecipients: 4,
      idempotencyKey: null,
    });
    expect(campaign!.body).toContain('I noticed');

    const rows = await db.select().from(emails).orderBy(asc(emails.scheduledAt));
    expect(rows.map((r) => r.recipient)).toEqual(['a@x.com', 'b@y.com', 'c@z.com', 'd@w.com']);
    for (const [i, row] of rows.entries()) {
      expect(row.status).toBe('scheduled');
      expect(row.attempts).toBe(0);
      expect(row.userId).toBe(userId);
      expect(row.subject).toBe('Quick question about Q1 hiring');
      expect(row.jobId).toBe(`email-${row.id}`);
      expect(row.scheduledAt.getTime()).toBe(startAt.getTime() + i * 5000);
      expect(row.originalScheduledAt.getTime()).toBe(row.scheduledAt.getTime());
    }
    // rotate: email i uses active senders [i % n], in creation order
    expect(rows.map((r) => r.senderId)).toEqual([s1.id, s2.id, s1.id, s2.id]);
  });

  it('enqueues one delayed job per email with the deterministic id and the right delay', async () => {
    await createTestSender();
    const startAt = new Date(Date.now() + 60_000);
    await post(body({ startAt: startAt.toISOString(), delayBetweenSeconds: 5 }));

    const rows = await db.select().from(emails).orderBy(asc(emails.scheduledAt));
    const queue = getEmailQueue();
    expect(await queue.getJobCounts()).toMatchObject({ delayed: 3, waiting: 0 });

    for (const row of rows) {
      const job = await queue.getJob(row.jobId);
      expect(job, row.jobId).toBeDefined();
      expect(job!.data).toEqual({ emailId: row.id });
      expect(await job!.getState()).toBe('delayed');
      // delay = scheduledAt − now at enqueue time, so it is within a couple of seconds
      expect(Math.abs(job!.opts.delay! - (row.scheduledAt.getTime() - Date.now()))).toBeLessThan(
        2500,
      );
    }
  });

  it('never plans closer than the minimum delay between sends', async () => {
    await createTestSender();
    await post(body({ delayBetweenSeconds: 0 }));
    const rows = await db.select().from(emails).orderBy(asc(emails.scheduledAt));
    expect(rows[1]!.scheduledAt.getTime() - rows[0]!.scheduledAt.getTime()).toBe(1000);
    expect(rows[2]!.scheduledAt.getTime() - rows[1]!.scheduledAt.getTime()).toBe(1000);
  });

  it('treats a start time in the past as now', async () => {
    await createTestSender();
    const before = Date.now();
    const res = await post(body({ startAt: '2020-01-01T00:00:00.000Z' }));
    const first = new Date(res.body.firstScheduledAt).getTime();
    expect(first).toBeGreaterThanOrEqual(before);
    expect(first).toBeLessThanOrEqual(Date.now());
    // due now, so the job is waiting rather than delayed
    expect(await getEmailQueue().getJobCounts()).toMatchObject({ delayed: 2, waiting: 1 });
  });

  it('single mode sends every email from the chosen sender', async () => {
    await createTestSender();
    const chosen = await createTestSender();
    const res = await post(body({ senderMode: 'single', senderId: chosen.id }));
    expect(res.status).toBe(201);
    const rows = await db.select().from(emails);
    expect(new Set(rows.map((r) => r.senderId))).toEqual(new Set([chosen.id]));
    const [campaign] = await db.select().from(campaigns);
    expect(campaign!.senderId).toBe(chosen.id);
  });

  it.each([
    ['an unknown sender', async () => '6f1c2b8e-0000-4000-8000-0000000000ff'],
    ['an inactive sender', async () => (await createTestSender({ isActive: false })).id],
  ])('rejects %s with SENDER_NOT_FOUND', async (_name, makeId) => {
    await createTestSender();
    const res = await post(body({ senderMode: 'single', senderId: await makeId() }));
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('SENDER_NOT_FOUND');
    expect(await db.select().from(campaigns)).toHaveLength(0);
  });

  it('rotate with no active senders is a clear 409 and saves nothing', async () => {
    await createTestSender({ isActive: false });
    const res = await post(body());
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('NO_ACTIVE_SENDERS');
    expect(await db.select().from(campaigns)).toHaveLength(0);
  });
});

describe('Idempotency-Key', () => {
  beforeEach(async () => {
    await createTestSender();
  });

  it('creates one campaign when the same key is posted twice', async () => {
    const payload = body();
    const first = await post(payload, { 'Idempotency-Key': 'key-1' });
    const second = await post(payload, { 'Idempotency-Key': 'key-1' });

    expect(first.status).toBe(201);
    expect(second.status).toBe(200);
    expect(second.body.campaignId).toBe(first.body.campaignId);
    expect(second.body.totalScheduled).toBe(3);
    expect(second.body.firstScheduledAt).toBe(first.body.firstScheduledAt);
    expect(second.body.lastScheduledAt).toBe(first.body.lastScheduledAt);
    expect(second.body.duplicatesRemoved).toBeNull(); // not recorded, so not guessed

    expect(await db.select().from(campaigns)).toHaveLength(1);
    expect(await db.select().from(emails)).toHaveLength(3);
    expect(await getEmailQueue().getJobCounts()).toMatchObject({ delayed: 3 });
  });

  it('ignores a changed body when the key is the same (the first submission wins)', async () => {
    const first = await post(body({ subject: 'First' }), { 'Idempotency-Key': 'k' });
    const second = await post(body({ subject: 'Second' }), { 'Idempotency-Key': 'k' });
    expect(second.body.campaignId).toBe(first.body.campaignId);
    expect((await db.select().from(campaigns))[0]!.subject).toBe('First');
  });

  it('different keys create different campaigns', async () => {
    const a = await post(body(), { 'Idempotency-Key': 'a' });
    const b = await post(body(), { 'Idempotency-Key': 'b' });
    expect(a.body.campaignId).not.toBe(b.body.campaignId);
    expect(await db.select().from(campaigns)).toHaveLength(2);
  });

  it('keys are per user: another user can reuse the same key', async () => {
    const other = await createTestUser();
    const mine = await post(body(), { 'Idempotency-Key': 'shared' });
    const theirs = await post(
      body(),
      { 'Idempotency-Key': 'shared' },
      await sessionCookieFor(other.id),
    );
    expect(theirs.status).toBe(201);
    expect(theirs.body.campaignId).not.toBe(mine.body.campaignId);
  });

  it('with no key, two identical posts make two campaigns', async () => {
    await post(body());
    await post(body());
    expect(await db.select().from(campaigns)).toHaveLength(2);
  });

  it('survives a burst of identical requests: exactly one campaign, one set of jobs', async () => {
    const payload = body();
    const results = await Promise.all(
      Array.from({ length: 6 }, () => post(payload, { 'Idempotency-Key': 'burst' })),
    );

    expect(results.filter((r) => r.status === 201)).toHaveLength(1);
    expect(results.filter((r) => r.status === 200)).toHaveLength(5);
    expect(new Set(results.map((r) => r.body.campaignId)).size).toBe(1);
    expect(await db.select().from(campaigns)).toHaveLength(1);
    expect(await db.select().from(emails)).toHaveLength(3);
    expect(await getEmailQueue().getJobCounts()).toMatchObject({ delayed: 3 });
  });

  it('a replay re-adds jobs that were lost between commit and enqueue', async () => {
    const first = await post(body(), { 'Idempotency-Key': 'lost' });
    const queue = getEmailQueue();
    const rows = await db.select().from(emails).where(eq(emails.campaignId, first.body.campaignId));

    // Simulate "the process died after the commit, before addBulk".
    for (const row of rows) await (await queue.getJob(row.jobId))!.remove();
    expect(await queue.getJobCounts()).toMatchObject({ delayed: 0, waiting: 0 });

    const replay = await post(body(), { 'Idempotency-Key': 'lost' });
    expect(replay.status).toBe(200);
    expect(await queue.getJobCounts()).toMatchObject({ delayed: 3 });
    for (const row of rows) expect(await queue.getJob(row.jobId)).toBeDefined();
  });
});

describe('GET /api/campaigns/:id', () => {
  beforeEach(async () => {
    await createTestSender();
  });

  it('returns the campaign with counts by status', async () => {
    const created = await post(body());
    const [first] = await db.select().from(emails).orderBy(asc(emails.scheduledAt));
    await db.update(emails).set({ status: 'sent' }).where(eq(emails.id, first!.id));

    const res = await request(app)
      .get(`/api/campaigns/${created.body.campaignId}`)
      .set('Cookie', cookie);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      id: created.body.campaignId,
      subject: 'Quick question about Q1 hiring',
      senderMode: 'rotate',
      hourlyLimit: 100,
      totalRecipients: 3,
      counts: { scheduled: 2, deferred: 0, sending: 0, sent: 1, failed: 0 },
    });
  });

  it('is invisible to other users and to bad ids', async () => {
    const created = await post(body());
    const other = await createTestUser();

    const theirs = await request(app)
      .get(`/api/campaigns/${created.body.campaignId}`)
      .set('Cookie', await sessionCookieFor(other.id));
    expect(theirs.status).toBe(404);
    expect(theirs.body.error.code).toBe('NOT_FOUND');

    expect((await request(app).get('/api/campaigns/not-a-uuid').set('Cookie', cookie)).status).toBe(
      404,
    );
    expect(
      (
        await request(app)
          .get('/api/campaigns/6f1c2b8e-0000-4000-8000-0000000000aa')
          .set('Cookie', cookie)
      ).status,
    ).toBe(404);
  });
});

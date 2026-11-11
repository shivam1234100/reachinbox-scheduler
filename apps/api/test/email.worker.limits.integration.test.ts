import { asc } from 'drizzle-orm';
import nodemailer from 'nodemailer';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { env } from '../src/config/env.js';
import { db } from '../src/db/client.js';
import { emails, sendLog, type Email } from '../src/db/schema.js';
import { createMailer, type MailTransport } from '../src/lib/mailer.js';
import { redis } from '../src/lib/redis.js';
import { windowOf } from '../src/lib/time.js';
import { createCampaign } from '../src/modules/campaigns/service.js';
import { findDuplicateSends } from '../src/modules/emails/duplicates.js';
import { createEmailWorker, type EmailWorkerHandle } from '../src/workers/email.worker.js';
import {
  closeTestQueues,
  createTestSender,
  createTestUser,
  resetDatabase,
  resetQueue,
  resetRedisKeys,
  waitFor,
} from './helpers.js';

/**
 * Real BullMQ workers, real Redis counters and real window rollover (the test config uses 4 s
 * windows and a 1 s minimum gap). The emails are planned 1 s apart, so about 4 become due per
 * window while the campaign only allows 3: a backlog builds and must be deferred, never dropped.
 */
const WINDOW_S = env.RATE_LIMIT_WINDOW_SECONDS;
const json = nodemailer.createTransport({ jsonTransport: true });
const transport: MailTransport = { sendMail: (m) => json.sendMail(m), close: () => {} };

let userId: string;
let senderId: string;
const handles: EmailWorkerHandle[] = [];

const startWorker = () => {
  const handle = createEmailWorker({ redis, mailer: createMailer(() => transport) });
  handles.push(handle);
  return handle;
};

beforeEach(async () => {
  await resetDatabase();
  await resetQueue();
  await resetRedisKeys();
  userId = (await createTestUser()).id;
  senderId = (await createTestSender()).id;
});

afterEach(async () => {
  await Promise.all(handles.splice(0).map((h) => h.close()));
});

afterAll(async () => {
  await resetQueue();
  await resetRedisKeys();
  await resetDatabase();
  await closeTestQueues();
});

async function schedule(count: number, hourlyLimit: number) {
  const result = await createCampaign(
    userId,
    {
      subject: 'Limits',
      body: 'Body',
      senderMode: 'single',
      senderId,
      recipients: Array.from({ length: count }, (_, i) => `lead${i}@example.test`),
      startAt: new Date(),
      delayBetweenSeconds: 0,
      hourlyLimit,
      duplicatesRemoved: 0,
    },
    null,
  );
  return result.body.campaignId;
}

const allRows = (): Promise<Email[]> =>
  db.select().from(emails).orderBy(asc(emails.originalScheduledAt));

/** Every seat counter that was ever written for this sender or campaign, window by window. */
async function seatCounters(campaignId: string): Promise<{ sender: number[]; campaign: number[] }> {
  const read = async (pattern: string) => {
    const keys = await redis.keys(pattern);
    return Promise.all(keys.map(async (key) => Number(await redis.get(key))));
  };
  return {
    sender: await read(`ri-test:rl:s:${senderId}:*`),
    campaign: await read(`ri-test:rl:c:${campaignId}:*`),
  };
}

async function runToCompletion(total: number) {
  const seen = new Set<string>();
  await waitFor(
    async () => {
      const rows = await allRows();
      for (const row of rows) seen.add(row.status);
      return rows.length === total && rows.every((r) => r.status === 'sent');
    },
    { timeoutMs: 80_000, intervalMs: 150, what: `all ${total} emails to be sent` },
  );
  return seen;
}

describe('the hourly limit with a real worker', () => {
  it('defers the overflow into later windows, never exceeds the limit, and sends everything', async () => {
    startWorker();
    const campaignId = await schedule(12, 3);

    const seen = await runToCompletion(12);

    expect(seen.has('deferred')).toBe(true); // some emails really were pushed to a later window

    // The invariant: a window never had more than 3 seats taken, and every email took exactly one.
    const counters = await seatCounters(campaignId);
    expect(Math.max(...counters.sender)).toBeLessThanOrEqual(3);
    expect(Math.max(...counters.campaign)).toBeLessThanOrEqual(3);
    expect(counters.sender.reduce((a, b) => a + b, 0)).toBe(12);
    expect(counters.campaign.reduce((a, b) => a + b, 0)).toBe(12);
    expect(counters.sender.length).toBeGreaterThanOrEqual(4); // 12 emails at 3 per window

    const rows = await allRows();
    // The UI shows the new time for deferred emails, and keeps the original for reference.
    const moved = rows.filter((r) => r.scheduledAt.getTime() > r.originalScheduledAt.getTime());
    expect(moved.length).toBeGreaterThan(0);
    // Order is preserved at window level: nobody overtakes an earlier email by a whole window.
    const windows = rows.map((r) => windowOf(r.scheduledAt.getTime(), WINDOW_S));
    expect(windows).toEqual([...windows].sort((a, b) => a - b));

    expect(await db.select().from(sendLog)).toHaveLength(12);
    expect(await findDuplicateSends()).toEqual([]);
  }, 100_000);

  it('holds with two worker processes sharing the same limits (no duplicates, no extra seats)', async () => {
    startWorker();
    startWorker();
    const campaignId = await schedule(12, 4);

    await runToCompletion(12);

    const counters = await seatCounters(campaignId);
    expect(Math.max(...counters.sender)).toBeLessThanOrEqual(4);
    expect(Math.max(...counters.campaign)).toBeLessThanOrEqual(4);
    expect(counters.sender.reduce((a, b) => a + b, 0)).toBe(12);

    const log = await db.select().from(sendLog);
    expect(log).toHaveLength(12);
    expect(new Set(log.map((l) => l.emailId)).size).toBe(12);
    expect(await findDuplicateSends()).toEqual([]);
  }, 100_000);
});

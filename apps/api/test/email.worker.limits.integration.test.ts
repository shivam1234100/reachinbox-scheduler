import { asc } from 'drizzle-orm';
import nodemailer from 'nodemailer';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { env } from '../src/config/env.js';
import { db } from '../src/db/client.js';
import { emails, sendLog, type Email } from '../src/db/schema.js';
import { createMailer, type MailTransport } from '../src/lib/mailer.js';
import { redis } from '../src/lib/redis.js';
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
 * Real BullMQ workers and the real Lua limiter (the test config uses a 4 s rolling window and a
 * 1 s minimum gap). The emails are planned 1 s apart, so about 4 become due per window while the
 * campaign only allows 3: a backlog builds and must be deferred, never dropped.
 */
const WINDOW_MS = env.RATE_LIMIT_WINDOW_SECONDS * 1000;
const GAP = env.MIN_DELAY_BETWEEN_SENDS_MS;
/** Sends are timed at the claim, a few ms after the limiter decided. */
const SLACK_MS = 100;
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

/** The most sends any rolling window holds, measured from the real send times. */
function maxInWindow(times: number[], windowMs: number): number {
  const sorted = [...times].sort((a, b) => a - b);
  let best = 0;
  for (let i = 0, j = 0; i < sorted.length; i += 1) {
    while (sorted[i]! - sorted[j]! >= windowMs) j += 1;
    best = Math.max(best, i - j + 1);
  }
  return best;
}

/** What actually happened: when each email went out, in send order. */
async function sendTimeline() {
  const rows = (await allRows()).filter((r) => r.status === 'sent' && r.claimedAt);
  const bySendTime = [...rows].sort((a, b) => a.claimedAt!.getTime() - b.claimedAt!.getTime());
  const times = bySendTime.map((r) => r.claimedAt!.getTime());
  const gaps = times.slice(1).map((t, k) => t - times[k]!);
  return { rows, bySendTime, times, gaps };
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

    // The invariant, measured on the real send times: no rolling 4 s window ever held more than
    // 3 sends, wherever it starts, and one sender's sends are always at least the gap apart.
    const { times, gaps, bySendTime } = await sendTimeline();
    expect(times).toHaveLength(12);
    expect(maxInWindow(times, WINDOW_MS - SLACK_MS)).toBeLessThanOrEqual(3);
    expect(Math.min(...gaps)).toBeGreaterThanOrEqual(GAP - SLACK_MS);
    // Strict order: every email went out after every email planned before it.
    const planned = bySendTime.map((r) => r.originalScheduledAt.getTime());
    expect(planned).toEqual([...planned].sort((a, b) => a - b));

    const rows = await allRows();
    // The UI shows the new time for deferred emails, and keeps the original for reference.
    const moved = rows.filter((r) => r.scheduledAt.getTime() > r.originalScheduledAt.getTime());
    expect(moved.length).toBeGreaterThan(0);
    void campaignId;

    expect(await db.select().from(sendLog)).toHaveLength(12);
    expect(await findDuplicateSends()).toEqual([]);
  }, 100_000);

  it('holds with two worker processes sharing the same limits (no duplicates, no extra seats)', async () => {
    startWorker();
    startWorker();
    const campaignId = await schedule(12, 4);

    await runToCompletion(12);

    const { times, gaps, bySendTime } = await sendTimeline();
    expect(times).toHaveLength(12);
    expect(maxInWindow(times, WINDOW_MS - SLACK_MS)).toBeLessThanOrEqual(4);
    expect(Math.min(...gaps)).toBeGreaterThanOrEqual(GAP - SLACK_MS);
    const planned = bySendTime.map((r) => r.originalScheduledAt.getTime());
    expect(planned).toEqual([...planned].sort((a, b) => a - b));
    void campaignId;

    const log = await db.select().from(sendLog);
    expect(log).toHaveLength(12);
    expect(new Set(log.map((l) => l.emailId)).size).toBe(12);
    expect(await findDuplicateSends()).toEqual([]);
  }, 100_000);
});

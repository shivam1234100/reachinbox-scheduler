import { asc, eq } from 'drizzle-orm';
import nodemailer, { type SentMessageInfo } from 'nodemailer';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { db } from '../src/db/client.js';
import { emails, sendLog } from '../src/db/schema.js';
import { createMailer, type MailMessage, type MailTransport } from '../src/lib/mailer.js';
import { redis } from '../src/lib/redis.js';
import { createCampaign } from '../src/modules/campaigns/service.js';
import { getEmailQueue } from '../src/queues/emailQueue.js';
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
 * These run a REAL BullMQ worker against real Redis and Postgres (under the test prefix), with
 * a no-network SMTP transport. They prove the wiring: delayed jobs fire when due, retries and
 * backoff apply, and nothing is sent twice.
 */
const json = nodemailer.createTransport({ jsonTransport: true });

function smtp(behaviour?: (m: MailMessage, call: number) => Promise<SentMessageInfo>) {
  const sent: MailMessage[] = [];
  const fake: MailTransport = {
    sendMail: async (m) => {
      sent.push(m);
      return behaviour ? behaviour(m, sent.length) : json.sendMail(m);
    },
    close: () => {},
  };
  return { fake, sent };
}

let userId: string;
let handle: EmailWorkerHandle | undefined;

beforeEach(async () => {
  await resetDatabase();
  await resetQueue();
  await resetRedisKeys();
  userId = (await createTestUser()).id;
  await createTestSender();
});

afterEach(async () => {
  await handle?.close();
  handle = undefined;
});

afterAll(async () => {
  await resetRedisKeys();
  await resetQueue();
  await resetDatabase();
  await closeTestQueues();
});

const input = (over: Partial<Parameters<typeof createCampaign>[1]> = {}) => ({
  subject: 'Hello',
  body: 'Body',
  senderMode: 'rotate' as const,
  senderId: null,
  recipients: ['a@x.com', 'b@x.com', 'c@x.com'],
  startAt: new Date(),
  delayBetweenSeconds: 0,
  hourlyLimit: 100,
  duplicatesRemoved: 0,
  ...over,
});

const statuses = async () =>
  (await db.select().from(emails).orderBy(asc(emails.scheduledAt))).map((e) => e.status);

describe('delayed jobs', () => {
  it('does not send before the scheduled time, then sends when it is due', async () => {
    const { fake, sent } = smtp();
    handle = createEmailWorker({ redis, mailer: createMailer(() => fake) });

    const startAt = new Date(Date.now() + 2500);
    await createCampaign(userId, input({ startAt, recipients: ['a@x.com'] }), null);

    // Delayed in Redis, and the worker (which is running) leaves it alone.
    expect(await getEmailQueue().getJobCounts()).toMatchObject({ delayed: 1 });
    await new Promise((resolve) => setTimeout(resolve, 1200));
    expect(sent).toHaveLength(0);
    expect(await statuses()).toEqual(['scheduled']);

    await waitFor(async () => (await statuses()).every((s) => s === 'sent'), {
      what: 'the email to be sent',
    });
    expect(sent).toHaveLength(1);
    expect(Date.now()).toBeGreaterThanOrEqual(startAt.getTime());
  });

  it('sends a whole campaign in order, exactly once each', async () => {
    const { fake, sent } = smtp();
    handle = createEmailWorker({ redis, mailer: createMailer(() => fake) });

    await createCampaign(userId, input(), null);
    await waitFor(async () => (await statuses()).every((s) => s === 'sent'), {
      what: 'all three emails to be sent',
    });

    expect(sent).toHaveLength(3);
    expect(new Set(sent.map((m) => m.messageId)).size).toBe(3);
    const log = await db.select().from(sendLog);
    expect(log).toHaveLength(3);
    expect(new Set(log.map((l) => l.emailId)).size).toBe(3); // one row per email, no duplicates

    const rows = await db.select().from(emails).orderBy(asc(emails.scheduledAt));
    const order = [...rows]
      .sort((a, b) => a.sentAt!.getTime() - b.sentAt!.getTime())
      .map((r) => r.recipient);
    expect(order).toEqual(['a@x.com', 'b@x.com', 'c@x.com']);
  });
});

describe('retries and backoff (real BullMQ)', () => {
  it('retries a transient failure with backoff and then succeeds', async () => {
    const { fake, sent } = smtp((m, call) =>
      call === 1
        ? Promise.reject(Object.assign(new Error('421 blip'), { responseCode: 421 }))
        : json.sendMail(m),
    );
    handle = createEmailWorker({ redis, mailer: createMailer(() => fake) });
    await createCampaign(userId, input({ recipients: ['a@x.com'] }), null);

    await waitFor(async () => (await statuses())[0] === 'sent', { what: 'the retry to succeed' });

    expect(sent).toHaveLength(2);
    const [row] = await db.select().from(emails);
    expect(row).toMatchObject({ status: 'sent', attempts: 2, lastError: null });
    expect(await db.select().from(sendLog)).toHaveLength(1);
  });

  it('gives up after EMAIL_JOB_ATTEMPTS attempts and marks the email failed', async () => {
    const { fake, sent } = smtp(() =>
      Promise.reject(Object.assign(new Error('421 still down'), { responseCode: 421 })),
    );
    handle = createEmailWorker({ redis, mailer: createMailer(() => fake) });
    await createCampaign(userId, input({ recipients: ['a@x.com'] }), null);

    await waitFor(async () => (await statuses())[0] === 'failed', { what: 'the email to fail' });

    expect(sent).toHaveLength(2); // EMAIL_JOB_ATTEMPTS is 2 in the test config
    const [row] = await db.select().from(emails);
    expect(row).toMatchObject({ status: 'failed', attempts: 2 });
    expect(row!.lastError).toContain('still down');
    expect(await db.select().from(sendLog)).toHaveLength(0);
  });

  it('does not retry a permanent error', async () => {
    const { fake, sent } = smtp(() =>
      Promise.reject(Object.assign(new Error('550 mailbox unavailable'), { responseCode: 550 })),
    );
    handle = createEmailWorker({ redis, mailer: createMailer(() => fake) });
    await createCampaign(userId, input({ recipients: ['a@x.com'] }), null);

    await waitFor(async () => (await statuses())[0] === 'failed', { what: 'the email to fail' });
    await new Promise((resolve) => setTimeout(resolve, 800)); // longer than the 200 ms backoff

    expect(sent).toHaveLength(1);
    expect(
      (await db.select().from(emails).where(eq(emails.recipient, 'a@x.com')))[0]!.attempts,
    ).toBe(1);
  });
});

describe('two worker processes on one queue', () => {
  it('send every email exactly once between them', async () => {
    const { fake, sent } = smtp(async (m) => {
      await new Promise((resolve) => setTimeout(resolve, 50));
      return json.sendMail(m);
    });
    const mailer = createMailer(() => fake);
    const second = createEmailWorker({ redis, mailer });
    handle = createEmailWorker({ redis, mailer });

    try {
      await createCampaign(
        userId,
        input({ recipients: Array.from({ length: 12 }, (_, i) => `u${i}@x.com`) }),
        null,
      );
      await waitFor(async () => (await statuses()).every((s) => s === 'sent'), {
        timeoutMs: 30_000,
        what: 'all twelve emails to be sent',
      });
    } finally {
      await second.close();
    }

    expect(sent).toHaveLength(12);
    const log = await db.select().from(sendLog);
    expect(log).toHaveLength(12);
    expect(new Set(log.map((l) => l.emailId)).size).toBe(12);
  });
});

import { eq } from 'drizzle-orm';
import nodemailer from 'nodemailer';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '../src/db/client.js';
import { emails, type Email, type Sender } from '../src/db/schema.js';
import { createMailer, type MailTransport } from '../src/lib/mailer.js';
import { redis } from '../src/lib/redis.js';
import { redisKey } from '../src/lib/redisKeys.js';
import { windowOf } from '../src/lib/time.js';
import { env } from '../src/config/env.js';
import {
  createEmailProcessor as createProcessor,
  type EmailJob,
  type EmailProcessorDeps,
} from '../src/workers/email.worker.js';
import {
  closeTestQueues,
  createTestCampaign,
  createTestSender,
  createTestUser,
  resetDatabase,
  resetRedisKeys,
} from './helpers.js';

const json = nodemailer.createTransport({ jsonTransport: true });
const okTransport: MailTransport = { sendMail: (m) => json.sendMail(m), close: () => {} };
const failingTransport = (error: Error): MailTransport => ({
  sendMail: async () => {
    throw error;
  },
  close: () => {},
});

const job = (emailId: string, over: Partial<EmailJob> = {}): EmailJob => {
  const stub: EmailJob = {
    data: { emailId },
    attemptsMade: 0,
    opts: { attempts: 3 },
    moveToDelayed: vi.fn(async () => {}),
    updateData: vi.fn(async (data) => {
      stub.data = data;
    }),
    ...over,
  };
  return stub;
};

let sender: Sender;
let userId: string;
let campaignId: string;

async function seedEmail(over: Partial<typeof emails.$inferInsert> = {}): Promise<Email> {
  const id = randomUUID();
  const [row] = await db
    .insert(emails)
    .values({
      id,
      campaignId,
      userId,
      senderId: sender.id,
      recipient: `to-${id}@example.test`,
      subject: 'Subject',
      scheduledAt: new Date(),
      originalScheduledAt: new Date(),
      jobId: `email-${id}`,
      ...over,
    })
    .returning();
  return row!;
}

/** Records the status Postgres had at the moment the processor told the search index. */
function recorder() {
  const seen: Array<{ emailId: string; status: string }> = [];
  const onEmailChanged = vi.fn(async (emailId: string) => {
    const [row] = await db.select().from(emails).where(eq(emails.id, emailId));
    seen.push({ emailId, status: row!.status });
  });
  return { seen, onEmailChanged, statuses: () => seen.map((s) => s.status) };
}

const processor = (deps: Partial<EmailProcessorDeps> & { transport?: MailTransport }) =>
  createProcessor({
    redis,
    mailer: createMailer(() => deps.transport ?? okTransport),
    sleep: async () => {},
    ...deps,
  });

beforeEach(async () => {
  await resetDatabase();
  await resetRedisKeys();
  userId = (await createTestUser()).id;
  sender = await createTestSender();
  campaignId = (await createTestCampaign(userId, sender.id)).id;
});

afterAll(async () => {
  await resetDatabase();
  await resetRedisKeys();
  await closeTestQueues();
});

describe('telling the search index about state changes', () => {
  it('a normal send reports "sending" and then "sent", each AFTER Postgres changed', async () => {
    const email = await seedEmail();
    const rec = recorder();

    await processor({ onEmailChanged: rec.onEmailChanged })(job(email.id), 'token');

    expect(rec.statuses()).toEqual(['sending', 'sent']);
    expect(rec.seen.every((s) => s.emailId === email.id)).toBe(true);
  });

  it('a deferral reports "deferred"', async () => {
    const email = await seedEmail();
    const rec = recorder();
    const next = windowOf(Date.now(), env.RATE_LIMIT_WINDOW_SECONDS) + 1;
    const process = processor({
      onEmailChanged: rec.onEmailChanged,
      reserveSeat: async () => ({ window: next, seat: 0, filled: false }),
    });

    await expect(process(job(email.id), 'token')).rejects.toThrow(); // DelayedError

    expect(rec.statuses()).toEqual(['deferred']);
  });

  it('a failed attempt that will be retried reports "sending" then "scheduled"', async () => {
    const email = await seedEmail();
    const rec = recorder();
    const process = processor({
      onEmailChanged: rec.onEmailChanged,
      transport: failingTransport(new Error('connection reset')),
    });

    await expect(process(job(email.id), 'token')).rejects.toThrow('connection reset');

    expect(rec.statuses()).toEqual(['sending', 'scheduled']);
  });

  it('a permanent failure reports "failed"', async () => {
    const email = await seedEmail();
    const rec = recorder();
    const rejected = Object.assign(new Error('550 mailbox unavailable'), { responseCode: 550 });
    const process = processor({
      onEmailChanged: rec.onEmailChanged,
      transport: failingTransport(rejected),
    });

    await expect(process(job(email.id), 'token')).rejects.toThrow();

    expect(rec.statuses()).toEqual(['sending', 'failed']);
  });

  it('finishing the books from a sent marker after a crash reports "sent"', async () => {
    const email = await seedEmail({ status: 'sending', claimedAt: new Date() });
    await redis.set(
      redisKey('sent', email.id),
      JSON.stringify({ messageId: '<m@x>', previewUrl: null, response: '250 ok' }),
    );
    const rec = recorder();

    const result = await processor({ onEmailChanged: rec.onEmailChanged })(job(email.id), 't');

    expect(result.outcome).toBe('recovered');
    expect(rec.statuses()).toEqual(['sent']);
  });

  it('reports nothing for an email that is already finished', async () => {
    const email = await seedEmail({ status: 'sent', sentAt: new Date() });
    const rec = recorder();

    const result = await processor({ onEmailChanged: rec.onEmailChanged })(job(email.id), 't');

    expect(result).toMatchObject({ outcome: 'skipped', reason: 'already-final' });
    expect(rec.onEmailChanged).not.toHaveBeenCalled();
  });
});

describe('search problems never touch sending', () => {
  it('an email is still sent, and recorded as sent, when the notification throws', async () => {
    const email = await seedEmail();
    const onEmailChanged = vi.fn(async () => {
      throw new Error('search queue exploded');
    });

    const result = await processor({ onEmailChanged })(job(email.id), 'token');

    expect(result.outcome).toBe('sent');
    expect(onEmailChanged).toHaveBeenCalledTimes(2); // tried at both state changes, kept going
    const [row] = await db.select().from(emails).where(eq(emails.id, email.id));
    expect(row?.status).toBe('sent');
  });

  it('a failed send is still recorded as failed when the notification throws', async () => {
    const email = await seedEmail();
    const process = processor({
      onEmailChanged: async () => {
        throw new Error('search queue exploded');
      },
      transport: failingTransport(Object.assign(new Error('550 no'), { responseCode: 550 })),
    });

    await expect(process(job(email.id), 'token')).rejects.toThrow('550 no');

    const [row] = await db.select().from(emails).where(eq(emails.id, email.id));
    expect(row).toMatchObject({ status: 'failed', lastError: expect.stringContaining('550') });
  });

  it('works with no notification hook at all', async () => {
    const email = await seedEmail();
    const result = await processor({})(job(email.id), 'token');
    expect(result.outcome).toBe('sent');
  });
});

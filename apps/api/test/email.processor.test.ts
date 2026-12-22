import { DelayedError, UnrecoverableError } from 'bullmq';
import { eq } from 'drizzle-orm';
import nodemailer, { type SentMessageInfo } from 'nodemailer';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '../src/db/client.js';
import { campaigns, emails, sendLog, type Email, type Sender } from '../src/db/schema.js';
import { createMailer, type MailMessage, type MailTransport } from '../src/lib/mailer.js';
import { redis } from '../src/lib/redis.js';
import { redisKey } from '../src/lib/redisKeys.js';
import { STALE_CLAIM_MS } from '../src/modules/emails/repo.js';
import {
  createEmailProcessor as createProcessor,
  type EmailJob,
  type EmailProcessorDeps,
} from '../src/workers/email.worker.js';
import {
  closeTestQueues,
  createTestSender,
  createTestUser,
  resetDatabase,
  resetRedisKeys,
} from './helpers.js';

/** Controls what the "SMTP server" does, and records every message it is given. */
function transport(
  behaviour?: (message: MailMessage, call: number) => Promise<SentMessageInfo> | SentMessageInfo,
) {
  const sent: MailMessage[] = [];
  const json = nodemailer.createTransport({ jsonTransport: true });
  const fake: MailTransport = {
    sendMail: async (message) => {
      sent.push(message);
      return behaviour ? behaviour(message, sent.length) : json.sendMail(message);
    },
    close: () => {},
  };
  return { fake, sent };
}

const smtpError = (props: { responseCode?: number; code?: string; message?: string }) =>
  Object.assign(new Error(props.message ?? 'smtp error'), props);

const job = (emailId: string, over: Partial<EmailJob> = {}): EmailJob => ({
  data: { emailId },
  attemptsMade: 0,
  opts: { attempts: 3 },
  moveToDelayed: vi.fn(async () => {}),
  ...over,
});

// The gap between sends is covered in email.limits.test.ts. Here nobody should really wait.
const createEmailProcessor = (deps: EmailProcessorDeps) =>
  createProcessor({ sleep: async () => {}, ...deps });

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
      subject: 'Hello <b>there</b>',
      scheduledAt: new Date(),
      originalScheduledAt: new Date(),
      jobId: `email-${id}`,
      ...over,
    })
    .returning();
  return row!;
}

const reload = async (id: string) => (await db.select().from(emails).where(eq(emails.id, id)))[0]!;
const logRows = (id: string) => db.select().from(sendLog).where(eq(sendLog.emailId, id));
const marker = (id: string) => redis.get(redisKey('sent', id));

beforeEach(async () => {
  await resetDatabase();
  await resetRedisKeys();
  const user = await createTestUser();
  userId = user.id;
  sender = await createTestSender({ label: 'Ethereal 1' });
  const [campaign] = await db
    .insert(campaigns)
    .values({
      userId,
      subject: 'Hello <b>there</b>',
      body: 'Line one\nLine <two> & more',
      senderMode: 'single',
      senderId: sender.id,
      startAt: new Date(),
      delayBetweenMs: 0,
      hourlyLimit: 100,
      totalRecipients: 1,
    })
    .returning();
  campaignId = campaign!.id;
});

afterAll(async () => {
  await resetDatabase();
  await resetRedisKeys();
  await closeTestQueues();
});

describe('a normal send', () => {
  it('claims, sends, writes the marker and finalizes with a send_log row', async () => {
    const email = await seedEmail();
    const { fake, sent } = transport();
    const process = createEmailProcessor({ redis, mailer: createMailer(() => fake) });

    const result = await process(job(email.id), 'token-1');

    expect(result).toMatchObject({ outcome: 'sent', messageId: `<${email.id}@reachinbox.local>` });
    const row = await reload(email.id);
    expect(row).toMatchObject({
      status: 'sent',
      attempts: 1,
      lastError: null,
      messageId: `<${email.id}@reachinbox.local>`,
    });
    expect(row.claimToken).toEqual(expect.any(String)); // unique per attempt
    expect(row.sentAt).toBeInstanceOf(Date);

    const log = await logRows(email.id);
    expect(log).toHaveLength(1);
    expect(log[0]).toMatchObject({ senderId: sender.id, messageId: row.messageId });

    expect(JSON.parse((await marker(email.id))!)).toMatchObject({ messageId: row.messageId });

    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      from: { name: 'Ethereal 1', address: sender.email },
      to: email.recipient,
      subject: 'Hello <b>there</b>',
      text: 'Line one\nLine <two> & more',
      html: '<div>Line one<br>\nLine &lt;two&gt; &amp; more</div>',
      headers: { 'X-Email-Id': email.id },
    });
  });

  it('works for an email that was deferred', async () => {
    const email = await seedEmail({ status: 'deferred' });
    const process = createEmailProcessor({ redis, mailer: createMailer(() => transport().fake) });
    await process(job(email.id), 't');
    expect((await reload(email.id)).status).toBe('sent');
  });
});

describe('idempotent no-ops', () => {
  it.each(['sent', 'failed'] as const)(
    'never touches an email that is already %s',
    async (status) => {
      const email = await seedEmail({ status });
      const { fake, sent } = transport();
      const process = createEmailProcessor({ redis, mailer: createMailer(() => fake) });

      expect(await process(job(email.id), 't')).toEqual({
        outcome: 'skipped',
        reason: 'already-final',
      });
      expect(sent).toHaveLength(0);
      expect(await logRows(email.id)).toHaveLength(0);
      expect((await reload(email.id)).attempts).toBe(0);
    },
  );

  it('skips an email that does not exist', async () => {
    const { fake, sent } = transport();
    const process = createEmailProcessor({ redis, mailer: createMailer(() => fake) });
    expect(await process(job(randomUUID()), 't')).toEqual({
      outcome: 'skipped',
      reason: 'not-found',
    });
    expect(sent).toHaveLength(0);
  });
});

describe('crash recovery (step A)', () => {
  it('finishes a "sending" email from its sent marker WITHOUT sending again', async () => {
    const email = await seedEmail({ status: 'sending', claimedAt: new Date(), attempts: 1 });
    await redis.set(
      redisKey('sent', email.id),
      JSON.stringify({
        messageId: '<recovered@x>',
        previewUrl: 'https://ethereal.email/message/abc',
        response: '250 OK',
      }),
      'EX',
      60,
    );
    const { fake, sent } = transport();
    const process = createEmailProcessor({ redis, mailer: createMailer(() => fake) });

    expect(await process(job(email.id), 't')).toEqual({
      outcome: 'recovered',
      messageId: '<recovered@x>',
    });

    expect(sent).toHaveLength(0);
    const row = await reload(email.id);
    expect(row).toMatchObject({
      status: 'sent',
      messageId: '<recovered@x>',
      previewUrl: 'https://ethereal.email/message/abc',
    });
    expect(await logRows(email.id)).toHaveLength(1);
  });

  it('recovering twice never writes a second send_log row', async () => {
    const email = await seedEmail({ status: 'sending', claimedAt: new Date() });
    await redis.set(
      redisKey('sent', email.id),
      JSON.stringify({ messageId: '<m@x>', previewUrl: null, response: null }),
      'EX',
      60,
    );
    const process = createEmailProcessor({ redis, mailer: createMailer(() => transport().fake) });

    await process(job(email.id), 't');
    await process(job(email.id), 't'); // now terminal, so a plain no-op
    expect(await logRows(email.id)).toHaveLength(1);
  });

  it('also recovers when a retry finds the row back in "scheduled" with a marker', async () => {
    const email = await seedEmail({ status: 'scheduled' });
    await redis.set(
      redisKey('sent', email.id),
      JSON.stringify({ messageId: '<m@x>', previewUrl: null, response: null }),
      'EX',
      60,
    );
    const { fake, sent } = transport();
    const process = createEmailProcessor({ redis, mailer: createMailer(() => fake) });

    expect((await process(job(email.id), 't')).outcome).toBe('recovered');
    expect(sent).toHaveLength(0);
    expect((await reload(email.id)).status).toBe('sent');
  });

  it('takes over a claim that has gone stale (its worker died before sending)', async () => {
    const email = await seedEmail({
      status: 'sending',
      attempts: 1,
      claimedAt: new Date(Date.now() - STALE_CLAIM_MS - 60_000),
      claimToken: 'dead-worker',
    });
    const { fake, sent } = transport();
    const process = createEmailProcessor({ redis, mailer: createMailer(() => fake) });

    expect((await process(job(email.id), 'new-worker')).outcome).toBe('sent');
    expect(sent).toHaveLength(1);
    const row = await reload(email.id);
    expect(row).toMatchObject({ status: 'sent', attempts: 2 });
    expect(row.claimToken).not.toBe('dead-worker');
  });

  it('waits for a fresh claim instead of finishing and leaving the row stuck in "sending"', async () => {
    const claimedAt = new Date(Date.now() - 20_000);
    const email = await seedEmail({
      status: 'sending',
      attempts: 1,
      claimedAt,
      claimToken: 'other',
    });
    const { fake, sent } = transport();
    const process = createEmailProcessor({ redis, mailer: createMailer(() => fake) });
    const j = job(email.id);

    await expect(process(j, 'my-token')).rejects.toBeInstanceOf(DelayedError);

    expect(sent).toHaveLength(0);
    expect(j.moveToDelayed).toHaveBeenCalledTimes(1);
    const [wakeAt, token] = vi.mocked(j.moveToDelayed).mock.calls[0]!;
    expect(token).toBe('my-token');
    // wakes just after the claim would become stale, when it can safely be taken over
    expect(wakeAt).toBe(claimedAt.getTime() + STALE_CLAIM_MS + 1000);
    expect(await reload(email.id)).toMatchObject({ status: 'sending', attempts: 1 }); // untouched
  });
});

describe('send failures', () => {
  const failing = (error: Error) => transport(() => Promise.reject(error));

  it('a permanent error (5xx) marks the email failed and is not retried', async () => {
    const email = await seedEmail();
    const process = createEmailProcessor({
      redis,
      mailer: createMailer(
        () => failing(smtpError({ responseCode: 550, message: '550 No such user' })).fake,
      ),
    });

    await expect(process(job(email.id), 't')).rejects.toBeInstanceOf(UnrecoverableError);

    expect(await reload(email.id)).toMatchObject({ status: 'failed', attempts: 1 });
    expect((await reload(email.id)).lastError).toContain('550');
    expect(await logRows(email.id)).toHaveLength(0);
    expect(await marker(email.id)).toBeNull();
  });

  it('rejected credentials (EAUTH) are permanent too', async () => {
    const email = await seedEmail();
    const process = createEmailProcessor({
      redis,
      mailer: createMailer(
        () => failing(smtpError({ code: 'EAUTH', message: 'Invalid login' })).fake,
      ),
    });
    await expect(process(job(email.id), 't')).rejects.toBeInstanceOf(UnrecoverableError);
    expect((await reload(email.id)).status).toBe('failed');
  });

  it('a transient error with attempts left returns the email to "scheduled" and lets BullMQ retry', async () => {
    const email = await seedEmail();
    const process = createEmailProcessor({
      redis,
      mailer: createMailer(
        () =>
          failing(
            Object.assign(smtpError({ code: 'ESOCKET', message: 'connection refused' }), {
              originalCode: 'ECONNREFUSED',
            }),
          ).fake,
      ),
    });

    const error = await process(job(email.id, { attemptsMade: 0 }), 't').catch((e: unknown) => e);

    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(UnrecoverableError);
    expect(await reload(email.id)).toMatchObject({ status: 'scheduled', attempts: 1 });
    expect((await reload(email.id)).lastError).toContain('connection refused');
  });

  it('a transient error on the final attempt marks the email failed', async () => {
    const email = await seedEmail({ attempts: 2 });
    const process = createEmailProcessor({
      redis,
      mailer: createMailer(
        () =>
          failing(
            Object.assign(smtpError({ code: 'ETIMEDOUT', message: 'timed out' }), {
              timeoutType: 'CONNECTION_TIMEOUT',
            }),
          ).fake,
      ),
    });

    const error = await process(
      job(email.id, { attemptsMade: 2, opts: { attempts: 3 } }),
      't',
    ).catch((e: unknown) => e);

    expect(error).not.toBeInstanceOf(UnrecoverableError); // BullMQ simply has no attempts left
    expect(await reload(email.id)).toMatchObject({ status: 'failed', attempts: 3 });
  });

  it('a retry after a transient failure can still succeed', async () => {
    const email = await seedEmail();
    const { fake, sent } = transport((_m, call) =>
      call === 1
        ? Promise.reject(smtpError({ responseCode: 421, message: 'blip' }))
        : nodemailer.createTransport({ jsonTransport: true }).sendMail(_m),
    );
    const process = createEmailProcessor({ redis, mailer: createMailer(() => fake) });

    await expect(process(job(email.id), 't')).rejects.toThrow('blip');
    expect((await process(job(email.id, { attemptsMade: 1 }), 't')).outcome).toBe('sent');

    expect(sent).toHaveLength(2);
    expect(await reload(email.id)).toMatchObject({ status: 'sent', attempts: 2, lastError: null });
    expect(await logRows(email.id)).toHaveLength(1);
  });
});

describe('after SMTP accepts the message', () => {
  it('still finalizes in Postgres when the Redis marker cannot be written', async () => {
    const email = await seedEmail();
    // Break only the marker write. The Lua scripts and reads still use the real connection.
    const spy = vi.spyOn(redis, 'set').mockRejectedValue(new Error('redis is down'));
    try {
      const process = createEmailProcessor({
        redis,
        mailer: createMailer(() => transport().fake),
      });

      expect((await process(job(email.id), 't')).outcome).toBe('sent');
      expect(spy).toHaveBeenCalled(); // it did try to write the marker
    } finally {
      spy.mockRestore();
    }
    expect(await marker(email.id)).toBeNull(); // and the marker really is missing
    expect((await reload(email.id)).status).toBe('sent');
    expect(await logRows(email.id)).toHaveLength(1);
  });
});

describe('two workers racing for the same email', () => {
  it('only one of them sends', async () => {
    const email = await seedEmail();
    // A slow SMTP server gives the second worker plenty of time to try its claim.
    const { fake, sent } = transport(async (m) => {
      await new Promise((resolve) => setTimeout(resolve, 150));
      return nodemailer.createTransport({ jsonTransport: true }).sendMail(m);
    });
    const mailer = createMailer(() => fake);
    const a = createEmailProcessor({ redis, mailer });
    const b = createEmailProcessor({ redis, mailer });

    const results = await Promise.allSettled([
      a(job(email.id), 'worker-a'),
      b(job(email.id), 'worker-b'),
    ]);

    expect(sent).toHaveLength(1);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const loser = results.find((r) => r.status === 'rejected') as PromiseRejectedResult;
    expect(loser.reason).toBeInstanceOf(DelayedError); // asked to look again later, not dropped
    expect(await logRows(email.id)).toHaveLength(1);
    expect((await reload(email.id)).attempts).toBe(1);
  });

  it('ten workers, one send', async () => {
    const email = await seedEmail();
    const { fake, sent } = transport(async (m) => {
      await new Promise((resolve) => setTimeout(resolve, 100));
      return nodemailer.createTransport({ jsonTransport: true }).sendMail(m);
    });
    const mailer = createMailer(() => fake);
    const results = await Promise.allSettled(
      Array.from({ length: 10 }, (_, i) =>
        createEmailProcessor({ redis, mailer })(job(email.id), `w${i}`),
      ),
    );
    expect(sent).toHaveLength(1);
    const outcomes = results.map((r) => (r.status === 'fulfilled' ? r.value.outcome : 'delayed'));
    expect(outcomes.filter((o) => o === 'sent')).toHaveLength(1);
    // Everyone else either saw the email finished or was told to look again later.
    expect(outcomes.every((o) => ['sent', 'skipped', 'delayed'].includes(o))).toBe(true);
    expect(await logRows(email.id)).toHaveLength(1);
  });
});

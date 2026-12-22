import { DelayedError, UnrecoverableError } from 'bullmq';
import { eq } from 'drizzle-orm';
import nodemailer, { type SentMessageInfo } from 'nodemailer';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { env } from '../src/config/env.js';
import { db } from '../src/db/client.js';
import { emails, sendLog, type Email, type Sender } from '../src/db/schema.js';
import { createMailer, type MailMessage, type MailTransport } from '../src/lib/mailer.js';
import { redis } from '../src/lib/redis.js';
import { redisKey } from '../src/lib/redisKeys.js';
import { turnKeys } from '../src/rateLimit/sendTurn.js';
import {
  INTERRUPTED_SEND_REASON,
  createEmailProcessor,
  type DeliveryUncertain,
  type EmailJob,
  type EmailProcessorDeps,
  type LimitReached,
} from '../src/workers/email.worker.js';
import {
  closeTestQueues,
  createTestCampaign,
  createTestSender,
  createTestUser,
  insertEmails,
  resetDatabase,
  resetRedisKeys,
} from './helpers.js';

const WINDOW_MS = env.RATE_LIMIT_WINDOW_SECONDS * 1000; // 4 s in the test config
const GAP = env.MIN_DELAY_BETWEEN_SENDS_MS; // 1 s

function transport(behaviour?: (m: MailMessage, call: number) => Promise<SentMessageInfo>) {
  const sent: MailMessage[] = [];
  const json = nodemailer.createTransport({ jsonTransport: true });
  const fake: MailTransport = {
    sendMail: async (m) => {
      sent.push(m);
      return behaviour ? behaviour(m, sent.length) : json.sendMail(m);
    },
    close: () => {},
  };
  return { fake, sent };
}

const job = (
  emailId: string,
  attemptsMade = 0,
): EmailJob & { moveToDelayed: ReturnType<typeof vi.fn> } => ({
  data: { emailId },
  attemptsMade,
  opts: { attempts: 3 },
  moveToDelayed: vi.fn(async () => {}),
});

let userId: string;
let sender: Sender;
let NOW: number;

/**
 * A processor with a fake clock. Sleeping advances the clock instead of waiting, so the limiter
 * (real Lua, real Redis) sees exactly the times the processor would see in production.
 */
function setup(
  extra: Partial<EmailProcessorDeps> = {},
  behaviour?: Parameters<typeof transport>[0],
) {
  const { fake, sent } = transport(behaviour);
  const limits: LimitReached[] = [];
  const uncertain: DeliveryUncertain[] = [];
  let now = NOW;
  const process = createEmailProcessor({
    redis,
    mailer: createMailer(() => fake),
    now: () => now,
    sleep: async (ms) => {
      now += ms;
    },
    onLimitReached: async (info) => void limits.push(info),
    onDeliveryUncertain: async (info) => void uncertain.push(info),
    ...extra,
  });
  return {
    process,
    sent,
    limits,
    uncertain,
    clock: () => now,
    setNow: (value: number) => (now = value),
  };
}

async function seed(hourlyLimit: number, count: number) {
  const campaign = await createTestCampaign(userId, sender.id, { hourlyLimit });
  const rows = await insertEmails(campaign, count, (i) => ({
    scheduledAt: new Date(NOW - 10_000 + i * 10),
    originalScheduledAt: new Date(NOW - 10_000 + i * 10),
  }));
  return { campaign, rows };
}

const reload = async (id: string): Promise<Email> =>
  (await db.select().from(emails).where(eq(emails.id, id)))[0]!;

const expectDelayed = (promise: Promise<unknown>) =>
  expect(promise).rejects.toBeInstanceOf(DelayedError);

beforeEach(async () => {
  await resetDatabase();
  await resetRedisKeys();
  userId = (await createTestUser()).id;
  sender = await createTestSender();
  NOW = Date.now();
});

afterAll(async () => {
  await resetDatabase();
  await resetRedisKeys();
  await closeTestQueues();
});

describe('sliding-window limit (send turn)', () => {
  it('sends within the limit and records the send in the rolling window', async () => {
    const { rows, campaign } = await seed(5, 1);
    const { process } = setup();

    expect(await process(job(rows[0]!.id), 't')).toMatchObject({ outcome: 'sent' });
    const keys = turnKeys(sender.id, campaign.id);
    expect(await redis.zscore(keys.senderWindow, rows[0]!.id)).toBe(String(NOW));
    expect(await redis.zscore(keys.campaignWindow, rows[0]!.id)).toBe(String(NOW));
  });

  it('waits out the minimum gap inside the job, measured from the previous send', async () => {
    const { rows } = await seed(5, 2);
    const { process, clock } = setup();

    await process(job(rows[0]!.id), 't');
    await process(job(rows[1]!.id), 't');
    expect(clock()).toBe(NOW + GAP);
    expect((await reload(rows[1]!.id)).status).toBe('sent');
  });

  it('defers the email that would exceed the limit to when the oldest send leaves the window', async () => {
    const { rows } = await seed(2, 3);
    const { process, limits } = setup();

    await process(job(rows[0]!.id), 't'); // NOW
    await process(job(rows[1]!.id), 't'); // NOW + 1 s, fills the limit
    const third = job(rows[2]!.id);
    await expectDelayed(process(third, 't'));

    const runAt = NOW + WINDOW_MS; // the first send leaves the rolling window
    expect(third.moveToDelayed).toHaveBeenCalledWith(runAt, 't');
    const row = await reload(rows[2]!.id);
    expect(row.status).toBe('deferred');
    expect(row.scheduledAt.getTime()).toBe(runAt);
    expect(row.originalScheduledAt.getTime()).toBe(NOW - 10_000 + 20); // history kept
    expect(limits.at(-1)).toMatchObject({ deferred: true, limitKind: 'campaign', resumeAt: runAt });
  });

  it("never lets a later email take a deferred email's seat (order survives deferral)", async () => {
    const { rows } = await seed(2, 4);
    const { process } = setup();

    await process(job(rows[0]!.id), 't');
    await process(job(rows[1]!.id), 't');
    const third = job(rows[2]!.id);
    const fourth = job(rows[3]!.id);
    await expectDelayed(process(third, 't'));
    await expectDelayed(process(fourth, 't'));

    const thirdAt = third.moveToDelayed.mock.calls[0]![0] as number;
    const fourthAt = fourth.moveToDelayed.mock.calls[0]![0] as number;
    expect(fourthAt).toBeGreaterThan(thirdAt);
  });

  it('sends the deferred email when it wakes up, using the seat it reserved', async () => {
    const { rows } = await seed(2, 3);
    const { process, setNow, sent } = setup();
    await process(job(rows[0]!.id), 't');
    await process(job(rows[1]!.id), 't');
    const third = job(rows[2]!.id);
    await expectDelayed(process(third, 't'));

    setNow(third.moveToDelayed.mock.calls[0]![0] as number);
    expect(await process(third, 't')).toMatchObject({ outcome: 'sent' });
    expect(sent).toHaveLength(3);
  });

  it('alerts the moment a send fills the limit, not only on a deferral', async () => {
    const { rows } = await seed(2, 2);
    const { process, limits } = setup();
    await process(job(rows[0]!.id), 't');
    expect(limits).toHaveLength(0);
    await process(job(rows[1]!.id), 't');
    expect(limits).toEqual([expect.objectContaining({ deferred: false, limitKind: 'campaign' })]);
  });

  it('deferring is not an attempt, so it can never use up the retries', async () => {
    const { rows } = await seed(1, 2);
    const { process } = setup();
    await process(job(rows[0]!.id), 't');
    await expectDelayed(process(job(rows[1]!.id), 't')); // DelayedError, which BullMQ does not count
    expect((await reload(rows[1]!.id)).attempts).toBe(0);
  });

  it('moves the job back to BullMQ when the sender stays busy for long', async () => {
    const { rows, campaign } = await seed(5, 1);
    // Another worker holds this sender's turn for a minute.
    await redis.set(turnKeys(sender.id, campaign.id).lock, 'other-worker', 'PX', 60_000);
    const { process } = setup();
    const j = job(rows[0]!.id);
    await expectDelayed(process(j, 't'));
    expect(j.moveToDelayed).toHaveBeenCalledTimes(1);
    expect((await reload(rows[0]!.id)).status).toBe('scheduled'); // untouched, not deferred
  });
});

describe('SMTP outcomes', () => {
  it('a sure failure (4xx) gives the seat back and is retried', async () => {
    const { rows, campaign } = await seed(5, 1);
    const { process } = setup({}, async () => {
      throw Object.assign(new Error('451 Try again later'), { responseCode: 451 });
    });
    await expect(process(job(rows[0]!.id), 't')).rejects.toThrow('451');

    const row = await reload(rows[0]!.id);
    expect(row.status).toBe('scheduled');
    expect(row.sendStartedAt).toBeNull();
    expect(await redis.zscore(turnKeys(sender.id, campaign.id).senderWindow, row.id)).toBeNull();
  });

  it('a 5xx is permanent: failed, not retried', async () => {
    const { rows } = await seed(5, 1);
    const { process } = setup({}, async () => {
      throw Object.assign(new Error('550 No such user'), { responseCode: 550 });
    });
    await expect(process(job(rows[0]!.id), 't')).rejects.toBeInstanceOf(UnrecoverableError);
    expect((await reload(rows[0]!.id)).status).toBe('failed');
  });

  it('no answer mid-conversation: held as uncertain, never resent, owner told, seat kept', async () => {
    const { rows, campaign } = await seed(5, 1);
    const { process, uncertain, sent } = setup({}, async () => {
      throw Object.assign(new Error('Timeout'), {
        code: 'ETIMEDOUT',
        timeoutType: 'SOCKET_TIMEOUT',
      });
    });
    await expect(process(job(rows[0]!.id), 't')).rejects.toBeInstanceOf(UnrecoverableError);

    const row = await reload(rows[0]!.id);
    expect(row.status).toBe('uncertain');
    expect(row.lastError).toMatch(/may have accepted/);
    expect(uncertain).toEqual([expect.objectContaining({ emailId: row.id })]);
    // The server may have the message, so it still counts against the limit.
    expect(
      await redis.zscore(turnKeys(sender.id, campaign.id).senderWindow, row.id),
    ).not.toBeNull();

    // A later run of the same job does nothing.
    expect(await process(job(row.id), 't')).toEqual({
      outcome: 'skipped',
      reason: 'already-final',
    });
    expect(sent).toHaveLength(1);
  });

  it('a connection that never opened is a sure failure, not uncertain', async () => {
    const { rows } = await seed(5, 1);
    const { process } = setup({}, async () => {
      throw Object.assign(new Error('connect ECONNREFUSED'), {
        code: 'ESOCKET',
        originalCode: 'ECONNREFUSED',
      });
    });
    await expect(process(job(rows[0]!.id), 't')).rejects.toThrow('ECONNREFUSED');
    expect((await reload(rows[0]!.id)).status).toBe('scheduled');
  });
});

describe('a worker that died mid-send', () => {
  const stale = () => new Date(NOW - 3 * 60_000);

  it('died after starting the SMTP call (no sent marker): held as uncertain, not resent', async () => {
    const { rows } = await seed(5, 1);
    await db
      .update(emails)
      .set({ status: 'sending', claimToken: 'dead', claimedAt: stale(), sendStartedAt: stale() })
      .where(eq(emails.id, rows[0]!.id));
    const { process, sent, uncertain } = setup();

    expect(await process(job(rows[0]!.id), 't')).toEqual({ outcome: 'uncertain' });
    const row = await reload(rows[0]!.id);
    expect(row.status).toBe('uncertain');
    expect(row.lastError).toBe(INTERRUPTED_SEND_REASON);
    expect(sent).toHaveLength(0);
    expect(uncertain).toHaveLength(1);
  });

  it('died after SMTP accepted (marker written): finishes the bookkeeping, no resend', async () => {
    const { rows } = await seed(5, 1);
    await db
      .update(emails)
      .set({ status: 'sending', claimToken: 'dead', claimedAt: stale(), sendStartedAt: stale() })
      .where(eq(emails.id, rows[0]!.id));
    await redis.set(
      redisKey('sent', rows[0]!.id),
      JSON.stringify({ messageId: '<m@x>', previewUrl: null, response: '250 OK' }),
    );
    const { process, sent } = setup();

    expect(await process(job(rows[0]!.id), 't')).toEqual({
      outcome: 'recovered',
      messageId: '<m@x>',
    });
    expect((await reload(rows[0]!.id)).status).toBe('sent');
    expect(sent).toHaveLength(0);
    expect(await db.select().from(sendLog).where(eq(sendLog.emailId, rows[0]!.id))).toHaveLength(1);
  });

  it('died before reaching SMTP (no send started): safe to send now', async () => {
    const { rows } = await seed(5, 1);
    await db
      .update(emails)
      .set({ status: 'sending', claimToken: 'dead', claimedAt: stale(), sendStartedAt: null })
      .where(eq(emails.id, rows[0]!.id));
    const { process, sent } = setup();

    expect(await process(job(rows[0]!.id), 't')).toMatchObject({ outcome: 'sent' });
    expect(sent).toHaveLength(1);
  });

  it('a FRESH claim by another worker is left alone: the job waits for it to resolve', async () => {
    const { rows } = await seed(5, 1);
    await db
      .update(emails)
      .set({
        status: 'sending',
        claimToken: 'alive',
        claimedAt: new Date(NOW),
        sendStartedAt: new Date(NOW),
      })
      .where(eq(emails.id, rows[0]!.id));
    const { process, sent } = setup();
    const j = job(rows[0]!.id);

    await expectDelayed(process(j, 't'));
    expect(sent).toHaveLength(0);
    expect((await reload(rows[0]!.id)).status).toBe('sending');
  });
});

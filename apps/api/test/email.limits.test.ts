import { DelayedError } from 'bullmq';
import { eq } from 'drizzle-orm';
import nodemailer, { type SentMessageInfo } from 'nodemailer';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { env } from '../src/config/env.js';
import { db } from '../src/db/client.js';
import { emails, type Campaign, type Email, type Sender } from '../src/db/schema.js';
import { createMailer, type MailMessage, type MailTransport } from '../src/lib/mailer.js';
import { redis } from '../src/lib/redis.js';
import { redisKey } from '../src/lib/redisKeys.js';
import { windowOf, windowStartMs } from '../src/lib/time.js';
import {
  createEmailProcessor,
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

const WINDOW_S = env.RATE_LIMIT_WINDOW_SECONDS; // 4 in the test config
const WINDOW_MS = WINDOW_S * 1000;
const GAP = env.MIN_DELAY_BETWEEN_SENDS_MS; // 1000

// Time is fixed, in the middle of the current window, so every window number is deterministic.
const W = windowOf(Date.now(), WINDOW_S);
const NOW = windowStartMs(W, WINDOW_S) + WINDOW_MS / 2;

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

const job = (emailId: string, data: Partial<EmailJob['data']> = {}): EmailJob => {
  const stub: EmailJob = {
    data: { emailId, ...data },
    attemptsMade: 0,
    opts: { attempts: 3 },
    moveToDelayed: vi.fn(async () => {}),
    updateData: vi.fn(async (next) => {
      stub.data = next;
    }),
  };
  return stub;
};

let userId: string;
let sender: Sender;

/** A processor whose clock is fixed, and which records the waits it was asked to make. */
function setup(
  extra: Partial<EmailProcessorDeps> = {},
  behaviour?: Parameters<typeof transport>[0],
) {
  const { fake, sent } = transport(behaviour);
  const sleeps: number[] = [];
  let now = NOW;
  const process = createEmailProcessor({
    redis,
    mailer: createMailer(() => fake),
    now: () => now,
    sleep: async (ms) => {
      sleeps.push(ms);
    },
    ...extra,
  });
  return { process, sent, sleeps, setNow: (value: number) => (now = value) };
}

async function seed(hourlyLimit: number, count: number, senderForEmails = sender) {
  const campaign: Campaign = await createTestCampaign(userId, senderForEmails.id, { hourlyLimit });
  const rows = await insertEmails(campaign, count, (i) => ({
    scheduledAt: new Date(NOW - 10_000 + i * 1000),
    originalScheduledAt: new Date(NOW - 10_000 + i * 1000),
  }));
  return { campaign, rows };
}

const reload = async (id: string): Promise<Email> =>
  (await db.select().from(emails).where(eq(emails.id, id)))[0]!;

const counter = (kind: 's' | 'c', id: string, window: number) =>
  redis.get(redisKey('rl', kind, id, String(window))).then((v) => Number(v ?? 0));

beforeEach(async () => {
  await resetDatabase();
  await resetRedisKeys();
  userId = (await createTestUser()).id;
  sender = await createTestSender();
});

afterAll(async () => {
  await resetDatabase();
  await resetRedisKeys();
  await closeTestQueues();
});

describe('hourly limit (step B)', () => {
  it('takes a seat in the current window and remembers it on the job', async () => {
    const { rows, campaign } = await seed(5, 1);
    const { process } = setup();
    const j = job(rows[0]!.id);

    await process(j, 't');

    expect(j.updateData).toHaveBeenCalledWith({ emailId: rows[0]!.id, reservedWindow: W });
    expect(await counter('s', sender.id, W)).toBe(1);
    expect(await counter('c', campaign.id, W)).toBe(1);
    expect((await reload(rows[0]!.id)).status).toBe('sent');
  });

  it('defers an email when the window is full: it is moved, not dropped or failed', async () => {
    const { rows } = await seed(2, 3);
    const { process, sent } = setup();

    await process(job(rows[0]!.id), 't');
    await process(job(rows[1]!.id), 't');
    const third = job(rows[2]!.id);
    await expect(process(third, 'tok')).rejects.toBeInstanceOf(DelayedError);

    const nextWindowStart = windowStartMs(W + 1, WINDOW_S);
    expect(sent).toHaveLength(2); // the third did not go out
    const row = await reload(rows[2]!.id);
    expect(row).toMatchObject({ status: 'deferred', attempts: 0, lastError: null });
    expect(row.scheduledAt.getTime()).toBe(nextWindowStart); // seat 0 of the next window
    expect(row.originalScheduledAt.getTime()).toBe(rows[2]!.originalScheduledAt.getTime());
    expect(third.moveToDelayed).toHaveBeenCalledWith(nextWindowStart, 'tok');
    expect(third.updateData).toHaveBeenCalledWith({ emailId: rows[2]!.id, reservedWindow: W + 1 });
  });

  it('keeps order inside the new window: seat order spaces them by the minimum gap', async () => {
    const { rows } = await seed(1, 4);
    const { process } = setup();

    await process(job(rows[0]!.id), 't'); // takes the only seat in W
    const runAts: number[] = [];
    for (const row of rows.slice(1)) {
      const j = job(row.id);
      await expect(process(j, 't')).rejects.toBeInstanceOf(DelayedError);
      runAts.push((await reload(row.id)).scheduledAt.getTime());
    }

    // The campaign allows one per window, so they land in W+1, W+2 and W+3, in original order.
    expect(runAts).toEqual([1, 2, 3].map((n) => windowStartMs(W + n, WINDOW_S)));
  });

  it('spaces emails that share a later window by seat order x the minimum gap', async () => {
    // 5 emails, 3 seats per window: the first 3 send now, the last 2 are deferred to the SAME
    // next window, where they take seats 0 and 1.
    const { rows } = await seed(3, 5);
    const { process } = setup();

    for (const row of rows.slice(0, 3)) await process(job(row.id), 't');
    const runAts: number[] = [];
    for (const row of rows.slice(3)) {
      await expect(process(job(row.id), 't')).rejects.toBeInstanceOf(DelayedError);
      runAts.push((await reload(row.id)).scheduledAt.getTime());
    }

    const nextWindow = windowStartMs(W + 1, WINDOW_S);
    expect(runAts).toEqual([nextWindow + 0 * GAP, nextWindow + 1 * GAP]); // original order kept
  });

  it('keeps a deferred email inside the window it reserved, even with many seats', async () => {
    // seat x gap would be 3 x 1000 = 3000 here, which fits; force a window that is too short
    // for the seats by checking the offset is capped just below the window length.
    const { rows } = await seed(1, 1);
    const { process } = setup({
      reserveSeat: async () => ({ window: W + 1, seat: 10_000, filled: false }),
    });
    await expect(process(job(rows[0]!.id), 't')).rejects.toBeInstanceOf(DelayedError);

    const runAt = (await reload(rows[0]!.id)).scheduledAt.getTime();
    expect(runAt).toBe(windowStartMs(W + 1, WINDOW_S) + WINDOW_MS - 1);
    expect(windowOf(runAt, WINDOW_S)).toBe(W + 1);
  });

  it('a job that wakes up inside its reserved window does not take a second seat', async () => {
    const { rows, campaign } = await seed(1, 2);
    const { process, setNow } = setup();

    await process(job(rows[0]!.id), 't');
    const second = job(rows[1]!.id);
    await expect(process(second, 't')).rejects.toBeInstanceOf(DelayedError); // reserved W+1

    expect(await counter('s', sender.id, W + 1)).toBe(1);
    setNow(windowStartMs(W + 1, WINDOW_S) + 10); // BullMQ wakes it in the window it reserved
    await process(second, 't');

    expect(await counter('s', sender.id, W + 1)).toBe(1); // still 1: no double counting
    expect(await counter('c', campaign.id, W + 1)).toBe(1);
    expect((await reload(rows[1]!.id)).status).toBe('sent');
  });

  it('a job that wakes up in a LATER window than it reserved reserves again', async () => {
    const { rows } = await seed(5, 1);
    const { process, setNow } = setup();
    // It reserved window W-1 long ago (for example the worker was down), and now it is window W.
    const j = job(rows[0]!.id, { reservedWindow: W - 1 });
    setNow(NOW);

    await process(j, 't');

    expect(j.updateData).toHaveBeenCalledWith({ emailId: rows[0]!.id, reservedWindow: W });
    expect(await counter('s', sender.id, W)).toBe(1);
  });

  it('a retry after an SMTP error in the same window does not consume another seat', async () => {
    const { rows } = await seed(5, 1);
    const { process } = setup({}, (m, call) =>
      call === 1
        ? Promise.reject(Object.assign(new Error('blip'), { code: 'ECONNECTION' }))
        : nodemailer.createTransport({ jsonTransport: true }).sendMail(m),
    );
    const j = job(rows[0]!.id);

    await expect(process(j, 't')).rejects.toThrow('blip');
    expect(await counter('s', sender.id, W)).toBe(1);

    j.attemptsMade = 1;
    await process(j, 't'); // BullMQ retries the same job, carrying the updated data
    expect(await counter('s', sender.id, W)).toBe(1);
    expect((await reload(rows[0]!.id)).status).toBe('sent');
  });

  it('when no seat is free within the lookahead it tries again one window later, untouched', async () => {
    const { rows } = await seed(5, 1);
    const { process, sent } = setup({ reserveSeat: async () => null });
    const j = job(rows[0]!.id);

    await expect(process(j, 'tok')).rejects.toBeInstanceOf(DelayedError);

    expect(j.moveToDelayed).toHaveBeenCalledWith(NOW + WINDOW_MS, 'tok');
    expect(sent).toHaveLength(0);
    expect(await reload(rows[0]!.id)).toMatchObject({ status: 'scheduled', attempts: 0 });
  });

  it('deferring is not an attempt, so it can never use up the retries', async () => {
    const { rows } = await seed(1, 2);
    const { process } = setup();
    await process(job(rows[0]!.id), 't');
    const j = job(rows[1]!.id);
    await expect(process(j, 't')).rejects.toBeInstanceOf(DelayedError);
    expect(j.attemptsMade).toBe(0);
    expect((await reload(rows[1]!.id)).attempts).toBe(0);
  });
});

describe('recovering an email whose worker died (step B meets a stale claim)', () => {
  const STALE = 2 * 60_000;

  it('moves it to a later window and shows it as deferred, instead of leaving it in "sending"', async () => {
    const { rows } = await seed(1, 2);
    const { process } = setup();
    await process(job(rows[0]!.id), 't'); // takes the only seat of this window

    // The second email was claimed by a worker that then died, long enough ago to be abandoned.
    await db
      .update(emails)
      .set({ status: 'sending', attempts: 1, claimedAt: new Date(NOW - STALE - 5_000) })
      .where(eq(emails.id, rows[1]!.id));

    const j = job(rows[1]!.id, { reservedWindow: W - 3 }); // its dead attempt reserved long ago
    await expect(process(j, 'tok')).rejects.toBeInstanceOf(DelayedError);

    const row = await reload(rows[1]!.id);
    expect(row.status).toBe('deferred');
    expect(row.scheduledAt.getTime()).toBe(windowStartMs(W + 1, WINDOW_S));
    expect(row.attempts).toBe(1); // deferring is not an attempt
    expect(j.moveToDelayed).toHaveBeenCalledWith(windowStartMs(W + 1, WINDOW_S), 'tok');
  });

  it('takes over a stale claim and sends when its window has room', async () => {
    const { rows } = await seed(5, 1);
    await db
      .update(emails)
      .set({ status: 'sending', attempts: 1, claimedAt: new Date(NOW - STALE - 5_000) })
      .where(eq(emails.id, rows[0]!.id));
    const { process, sent } = setup();

    await process(job(rows[0]!.id, { reservedWindow: W - 3 }), 't');

    expect(sent).toHaveLength(1);
    expect(await reload(rows[0]!.id)).toMatchObject({ status: 'sent', attempts: 2 });
  });

  it('a FRESH claim by another worker costs no hourly seat and no gap slot', async () => {
    const { rows, campaign } = await seed(5, 1);
    await db
      .update(emails)
      .set({ status: 'sending', attempts: 1, claimedAt: new Date(NOW - 10_000) })
      .where(eq(emails.id, rows[0]!.id));
    const { process, sent, sleeps } = setup();

    await expect(process(job(rows[0]!.id), 't')).rejects.toBeInstanceOf(DelayedError);

    expect(sent).toHaveLength(0);
    expect(sleeps).toEqual([]);
    expect(await counter('s', sender.id, W)).toBe(0);
    expect(await counter('c', campaign.id, W)).toBe(0);
    expect(await redis.exists(redisKey('gap', sender.id))).toBe(0);
    expect((await reload(rows[0]!.id)).status).toBe('sending'); // untouched
  });
});

describe('limit-reached notification hook', () => {
  it('fires once when the seat that fills the window is taken', async () => {
    const { rows, campaign } = await seed(2, 2);
    const calls: LimitReached[] = [];
    const { process } = setup({ onLimitReached: async (info) => void calls.push(info) });

    await process(job(rows[0]!.id), 't');
    expect(calls).toHaveLength(0); // room left
    await process(job(rows[1]!.id), 't'); // the 2nd seat fills the window

    expect(calls).toEqual([
      {
        userId,
        campaignId: campaign.id,
        campaignSubject: 'Subject',
        senderId: sender.id,
        senderEmail: sender.email,
        window: W,
        limit: 2,
        limitKind: 'campaign',
        deferred: false,
      },
    ]);
  });

  it('fires when an email is deferred, saying so', async () => {
    const { rows } = await seed(1, 2);
    const calls: LimitReached[] = [];
    const { process } = setup({ onLimitReached: async (info) => void calls.push(info) });

    await process(job(rows[0]!.id), 't'); // fills the window
    await expect(process(job(rows[1]!.id), 't')).rejects.toBeInstanceOf(DelayedError);

    expect(calls.map((c) => c.deferred)).toEqual([false, true]);
    expect(calls.every((c) => c.window === W)).toBe(true);
  });

  it('a failing notifier never stops an email from being sent', async () => {
    const { rows } = await seed(1, 1);
    const { process, sent } = setup({
      onLimitReached: async () => {
        throw new Error('slack is down');
      },
    });
    await process(job(rows[0]!.id), 't'); // this seat fills the window, so the hook runs and throws
    expect(sent).toHaveLength(1);
    expect((await reload(rows[0]!.id)).status).toBe('sent');
  });
});

describe('minimum gap between sends (step C)', () => {
  it('waits one gap for the second send from the same sender, and not for the first', async () => {
    const { rows } = await seed(50, 3);
    const { process, sleeps } = setup();

    await process(job(rows[0]!.id), 't');
    expect(sleeps).toEqual([]); // first send: straight away
    await process(job(rows[1]!.id), 't');
    await process(job(rows[2]!.id), 't');

    // The clock is frozen, so the 2nd and 3rd are told to wait 1 and 2 gaps.
    expect(sleeps).toEqual([GAP, 2 * GAP]);
  });

  it('does not make different senders wait for each other', async () => {
    const other = await createTestSender();
    const { rows: mine } = await seed(50, 1);
    const { rows: theirs } = await seed(50, 1, other);
    const { process, sleeps } = setup();

    await process(job(mine[0]!.id), 't');
    await process(job(theirs[0]!.id), 't');

    expect(sleeps).toEqual([]);
  });

  it('hands every concurrent job of one sender its own slot, so nobody sends early', async () => {
    const { rows } = await seed(50, 5);
    const { process, sleeps, sent } = setup();

    await Promise.all(rows.map((row) => process(job(row.id), `t-${row.id}`)));

    expect(sent).toHaveLength(5);
    // slot 0 goes at once (no sleep); the other four wait 1, 2, 3 and 4 gaps
    expect([...sleeps].sort((a, b) => a - b)).toEqual([GAP, 2 * GAP, 3 * GAP, 4 * GAP]);
  });

  it('a deferred email takes no gap slot until it actually sends', async () => {
    const { rows } = await seed(1, 2);
    const { process, sleeps } = setup();
    await process(job(rows[0]!.id), 't');
    await expect(process(job(rows[1]!.id), 't')).rejects.toBeInstanceOf(DelayedError);
    expect(await redis.exists(redisKey('gap', sender.id))).toBe(1); // from the first send only
    expect(sleeps).toEqual([]);
  });
});

describe('two processors sharing the limits', () => {
  it('never exceed the campaign limit between them', async () => {
    const { rows, campaign } = await seed(3, 8);
    const a = setup().process;
    const b = setup().process;

    const results = await Promise.allSettled(
      rows.map((row, i) => (i % 2 === 0 ? a : b)(job(row.id), `t${i}`)),
    );

    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(3); // 3 sent now
    const deferred = results.filter((r) => r.status === 'rejected') as PromiseRejectedResult[];
    expect(deferred).toHaveLength(5);
    expect(deferred.every((d) => d.reason instanceof DelayedError)).toBe(true);
    expect(await counter('c', campaign.id, W)).toBe(3);

    const statuses = (await db.select().from(emails)).map((e) => e.status).sort();
    expect(statuses).toEqual([
      'deferred',
      'deferred',
      'deferred',
      'deferred',
      'deferred',
      'sent',
      'sent',
      'sent',
    ]);
  });
});

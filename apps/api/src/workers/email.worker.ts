import { DelayedError, UnrecoverableError, Worker, type Job } from 'bullmq';
import type { Redis } from 'ioredis';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { env } from '../config/env.js';
import { describeError } from '../lib/errors.js';
import { logger } from '../lib/logger.js';
import { buildMessage, isPermanentSmtpError, type Mailer, type SendResult } from '../lib/mailer.js';
import { redisKey } from '../lib/redisKeys.js';
import { sleep as realSleep, windowOf, windowStartMs } from '../lib/time.js';
import {
  STALE_CLAIM_MS,
  claimForSending,
  finalizeSent,
  getEmailForSend,
  markAttemptFailed,
  markDeferred,
  type EmailForSend,
  type SentDetails,
} from '../modules/emails/repo.js';
import { closeRedis, createBullConnection } from '../queues/connection.js';
import { EMAIL_QUEUE, type EmailJobData } from '../queues/emailQueue.js';
import { reserveSeat, type Seat, type SeatRequest } from '../rateLimit/hourlyLimiter.js';
import { reserveGapSlot } from '../rateLimit/throttle.js';

/** Redis remembers that SMTP accepted an email, so a crash before the DB update cannot resend. */
const SENT_MARKER_TTL_S = 7 * 24 * 60 * 60;
const sentKey = (emailId: string) => redisKey('sent', emailId);

const sentMarkerSchema = z.object({
  messageId: z.string(),
  previewUrl: z.string().nullable(),
  response: z.string().nullable(),
});

/** The slice of a BullMQ Job the processor uses, so tests can pass a plain object. */
export type EmailJob = Pick<
  Job<EmailJobData>,
  'data' | 'attemptsMade' | 'opts' | 'moveToDelayed' | 'updateData'
>;

export type EmailJobResult =
  | { outcome: 'sent'; messageId: string; previewUrl: string | null }
  | { outcome: 'recovered'; messageId: string }
  | { outcome: 'skipped'; reason: 'not-found' | 'already-final' };

/** Handed to the notifier (Slack) the moment a window fills or a send is deferred. */
export interface LimitReached {
  userId: string;
  campaignId: string;
  campaignSubject: string;
  senderId: string;
  senderEmail: string;
  /** The window that ran out of seats. */
  window: number;
  /** min(sender limit, campaign limit): the number that actually bound. */
  limit: number;
  limitKind: 'sender' | 'campaign';
  /** True when this email did not get a seat in `window` and was pushed to a later one. */
  deferred: boolean;
}

export interface EmailProcessorDeps {
  redis: Redis;
  mailer: Mailer;
  /** Called when a window fills or an email is deferred. Failures never affect sending. */
  onLimitReached?: (info: LimitReached) => Promise<void>;
  /**
   * Called after every state change of an email (deferred, sending, failed attempt, sent) so the
   * search index follows along. Failures never affect sending.
   */
  onEmailChanged?: (emailId: string) => Promise<void>;
  // Replaceable so tests can control time and skip real waiting.
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  reserveSeat?: (request: SeatRequest) => Promise<Seat | null>;
}

async function readSentMarker(redis: Redis, emailId: string): Promise<SentDetails | null> {
  const raw = await redis.get(sentKey(emailId));
  if (!raw) return null;
  const parsed = sentMarkerSchema.safeParse(JSON.parse(raw));
  return parsed.success ? parsed.data : null;
}

/**
 * The email-send processor (spec section 8.1). Every state change is a conditional UPDATE, every
 * counter and slot is an atomic Lua script in Redis, and nothing that matters for correctness
 * lives in this process's memory.
 *
 *   A  crash recovery from the sent marker
 *   B  hourly limit: reserve a seat atomically, or defer to a later window (never drop)
 *   C  per-sender minimum gap: reserve the next free slot, then wait for it
 *   D  claim the row (exactly one worker wins), send, marker, finalize
 */
export function createEmailProcessor(deps: EmailProcessorDeps) {
  const { redis, mailer, onLimitReached, onEmailChanged } = deps;
  const now = deps.now ?? Date.now;
  const sleep = deps.sleep ?? realSleep;
  const seatFor = deps.reserveSeat ?? ((request: SeatRequest) => reserveSeat(redis, request));
  const windowSeconds = env.RATE_LIMIT_WINDOW_SECONDS;
  const windowMs = windowSeconds * 1000;

  async function notify(info: LimitReached): Promise<void> {
    if (!onLimitReached) return;
    try {
      await onLimitReached(info);
    } catch (err) {
      logger.error({ err: describeError(err) }, 'limit-reached notification failed');
    }
  }

  /** Tells the search index this email changed. Whatever happens here, sending carries on. */
  async function changed(emailId: string): Promise<void> {
    if (!onEmailChanged) return;
    try {
      await onEmailChanged(emailId);
    } catch (err) {
      logger.error({ emailId, err: describeError(err) }, 'search-index notification failed');
    }
  }

  /** Moves the job to a later time. Always ends in DelayedError. */
  async function delayJob(job: EmailJob, token: string | undefined, runAt: number): Promise<never> {
    await job.moveToDelayed(runAt, token);
    throw new DelayedError(); // does not count as an attempt
  }

  /**
   * Another worker holds a claim on this email. Decide whether to give up, or wait for the claim
   * to go stale so a dead worker's email is not left stuck in `sending` forever.
   */
  async function waitForClaim(
    job: EmailJob,
    token: string | undefined,
    current: EmailForSend | undefined,
  ) {
    if (!current || current.email.status === 'sent' || current.email.status === 'failed') {
      return { outcome: 'skipped', reason: current ? 'already-final' : 'not-found' } as const;
    }

    // Still in flight. Either another worker is mid-send (it will finish, and we will find the
    // email sent when we wake up), or its worker died and the claim goes stale. Wait for the
    // claim to become stale and look again. This does not count as an attempt.
    const claimedAt = current.email.claimedAt?.getTime() ?? now();
    return delayJob(job, token, Math.max(claimedAt + STALE_CLAIM_MS + 1000, now() + 1000));
  }

  /**
   * (B) Reserve a seat in the hourly window. Returns normally when the email may be sent now.
   * When the current window is full the email is deferred into the next window that has room,
   * and this throws DelayedError.
   */
  async function ensureSeat(job: EmailJob, token: string | undefined, loaded: EmailForSend) {
    const { email, hourlyLimit, sender } = loaded;
    const currentWindow = windowOf(now(), windowSeconds);

    // Already reserved for this window (this job woke up in its window, or is retrying after an
    // SMTP error): do not take a second seat.
    if (job.data.reservedWindow === currentWindow) return;

    const senderLimit = env.MAX_EMAILS_PER_HOUR_PER_SENDER;
    const seat = await seatFor({
      senderId: sender.id,
      campaignId: email.campaignId,
      startWindow: currentWindow,
      senderLimit,
      campaignLimit: hourlyLimit,
    });

    if (!seat) {
      // Nothing free within the lookahead. Try again one window from now.
      logger.warn(
        { emailId: email.id },
        'no free hourly seat within the lookahead, retrying later',
      );
      return delayJob(job, token, now() + windowMs);
    }
    await job.updateData({ ...job.data, reservedWindow: seat.window });

    const deferred = seat.window !== currentWindow;
    if (deferred || seat.filled) {
      await notify({
        userId: email.userId,
        campaignId: email.campaignId,
        campaignSubject: email.subject,
        senderId: sender.id,
        senderEmail: sender.email,
        window: currentWindow,
        limit: Math.min(senderLimit, hourlyLimit),
        limitKind: hourlyLimit <= senderLimit ? 'campaign' : 'sender',
        deferred,
      });
    }
    if (!deferred) return;

    // The current window is full. Seat order inside the new window keeps the original order. The
    // offset is capped so the job still wakes up inside the window it reserved.
    const offset = Math.min(seat.seat * env.MIN_DELAY_BETWEEN_SENDS_MS, windowMs - 1);
    const runAt = windowStartMs(seat.window, windowSeconds) + offset;
    await markDeferred(email.id, new Date(runAt));
    await changed(email.id);
    logger.info(
      { emailId: email.id, fromWindow: currentWindow, toWindow: seat.window, runAt },
      'hourly limit reached, email deferred to the next window',
    );
    return delayJob(job, token, runAt);
  }

  return async function processEmail(job: EmailJob, token?: string): Promise<EmailJobResult> {
    const loaded = await getEmailForSend(job.data.emailId);
    if (!loaded) return { outcome: 'skipped', reason: 'not-found' };
    const { email, body, sender } = loaded;

    // Idempotent no-op: a finished email is never touched again.
    if (email.status === 'sent' || email.status === 'failed') {
      return { outcome: 'skipped', reason: 'already-final' };
    }

    // (A) Crash recovery. SMTP accepted this email earlier but the process died before the
    // database was updated, so finish the bookkeeping WITHOUT sending again. Checked for any
    // non-final status, because a retry can find the row back in `scheduled`.
    const marker = await readSentMarker(redis, email.id);
    if (marker) {
      await finalizeSent(email, marker);
      await changed(email.id);
      logger.info({ emailId: email.id }, 'recovered a sent email from its marker, no resend');
      return { outcome: 'recovered', messageId: marker.messageId };
    }

    // Someone else claimed this email a moment ago and may be sending it right now. Do not take an
    // hourly seat or a gap slot for it: just wait until that claim can be judged (sent, or stale).
    const claimIsStale =
      email.claimedAt !== null && email.claimedAt.getTime() < now() - STALE_CLAIM_MS;
    if (email.status === 'sending' && !claimIsStale) return waitForClaim(job, token, loaded);

    // (B) Hourly limit. Throws DelayedError when the email is moved to a later window.
    await ensureSeat(job, token, loaded);

    // (C) Per-sender minimum gap: take the next free slot atomically, then wait for it. The wait
    // is bounded by concurrency x gap, which is far below the job lock.
    const slot = await reserveGapSlot(redis, sender.id, now(), env.MIN_DELAY_BETWEEN_SENDS_MS);
    if (slot > now()) await sleep(slot - now());

    // (D) Claim the row. Exactly one worker can win.
    const claimed = await claimForSending(email.id, token ?? randomUUID());
    if (!claimed) return waitForClaim(job, token, await getEmailForSend(email.id));
    await changed(email.id); // now `sending`

    let result: SendResult;
    try {
      result = await mailer.send(sender, buildMessage({ ...email, body }));
    } catch (err) {
      const permanent = isPermanentSmtpError(err);
      const final = permanent || job.attemptsMade + 1 >= (job.opts.attempts ?? 1);
      const reason = describeError(err);
      await markAttemptFailed(email.id, reason, final);
      await changed(email.id);
      logger.warn({ emailId: email.id, permanent, final, err: reason }, 'send failed');
      // BullMQ applies the configured backoff to a plain error and gives up on an unrecoverable one.
      throw permanent ? new UnrecoverableError(reason) : err;
    }

    // SMTP accepted the message. Write the Redis marker FIRST, so a crash from here on cannot
    // lead to a second send, then record it in Postgres. These are outside the try on purpose:
    // an error here is NOT a failed send and must not reset the row to `scheduled`. The job
    // retries, and step (A) finishes the bookkeeping from the marker.
    const sent: SentDetails = {
      messageId: result.messageId,
      previewUrl: result.previewUrl,
      response: result.response,
    };
    try {
      await redis.set(sentKey(email.id), JSON.stringify(sent), 'EX', SENT_MARKER_TTL_S);
    } catch (err) {
      // The email IS sent. Losing the marker only weakens crash protection, so record it in
      // Postgres (the source of truth) right away rather than failing the job.
      logger.error(
        { emailId: email.id, err: describeError(err) },
        'could not write the sent marker',
      );
    }
    await finalizeSent(email, sent);
    await changed(email.id);

    return { outcome: 'sent', messageId: result.messageId, previewUrl: result.previewUrl };
  };
}

/** Spec section 8.1: lock for 60 s, check for stalled jobs every 30 s, give up after 2 stalls. */
const WORKER_LOCK_MS = 60_000;
const WORKER_STALLED_INTERVAL_MS = 30_000;
const WORKER_MAX_STALLED = 2;

export interface EmailWorkerHandle {
  worker: Worker<EmailJobData>;
  /** Waits for active jobs to finish, then closes the worker and its Redis connection. */
  close(): Promise<void>;
}

export function createEmailWorker(deps: Omit<EmailProcessorDeps, 'now'>): EmailWorkerHandle {
  const connection = createBullConnection('reachinbox-worker-email');
  const worker = new Worker<EmailJobData>(EMAIL_QUEUE, createEmailProcessor(deps), {
    connection,
    prefix: env.QUEUE_PREFIX,
    concurrency: env.WORKER_CONCURRENCY,
    lockDuration: WORKER_LOCK_MS,
    stalledInterval: WORKER_STALLED_INTERVAL_MS,
    maxStalledCount: WORKER_MAX_STALLED,
  });

  worker.on('failed', (job, err) =>
    logger.warn({ jobId: job?.id, err: describeError(err) }, 'email job failed'),
  );
  worker.on('stalled', (jobId) => logger.warn({ jobId }, 'email job stalled, will be retried'));
  worker.on('error', (err) => logger.error({ err: describeError(err) }, 'email worker error'));

  return {
    worker,
    async close() {
      await worker.close(); // waits for jobs that are running right now
      await closeRedis(connection);
    },
  };
}

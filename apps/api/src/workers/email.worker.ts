import { DelayedError, UnrecoverableError, Worker, type Job } from 'bullmq';
import type { Redis } from 'ioredis';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { env } from '../config/env.js';
import { describeError } from '../lib/errors.js';
import { logger } from '../lib/logger.js';
import { buildMessage, classifySmtpError, type Mailer, type SendResult } from '../lib/mailer.js';
import { redisKey } from '../lib/redisKeys.js';
import { sleep as realSleep, windowOf } from '../lib/time.js';
import {
  STALE_CLAIM_MS,
  claimForSending,
  finalizeSent,
  getEmailForSend,
  markAttemptFailed,
  markDeferred,
  markSendStarted,
  markUncertain,
  type EmailForSend,
  type SentDetails,
} from '../modules/emails/repo.js';
import { closeRedis, createBullConnection } from '../queues/connection.js';
import { EMAIL_QUEUE, type EmailJobData } from '../queues/emailQueue.js';
import {
  TURN_POLL_MS,
  acquireSendTurn,
  leaveSendLine,
  releaseSendTurn,
  type ReleaseRequest,
  type TurnDecision,
  type TurnRequest,
} from '../rateLimit/sendTurn.js';

/** Redis remembers that SMTP accepted an email, so a crash before the DB update cannot resend. */
const SENT_MARKER_TTL_S = 7 * 24 * 60 * 60;
const sentKey = (emailId: string) => redisKey('sent', emailId);

/** Waiting for a turn inside the job is fine for a short while; longer waits go back to BullMQ. */
const MAX_IN_JOB_WAIT_MS = 20_000;
/** A deferral this short is simply waited out, instead of moving the job and alerting. */
const SHORT_DEFER_MS = 1_000;
/** Waiters re-poll at least this often, so their place in the sender's line stays fresh. */
const MAX_POLL_SLEEP_MS = 1_000;

export const INTERRUPTED_SEND_REASON =
  'The worker stopped while this email was being handed to SMTP, so it is unknown whether it was ' +
  'delivered. It was not sent again automatically, to avoid a duplicate.';

const sentMarkerSchema = z.object({
  messageId: z.string(),
  previewUrl: z.string().nullable(),
  response: z.string().nullable(),
});

/** The slice of a BullMQ Job the processor uses, so tests can pass a plain object. */
export type EmailJob = Pick<Job<EmailJobData>, 'data' | 'attemptsMade' | 'opts' | 'moveToDelayed'>;

export type EmailJobResult =
  | { outcome: 'sent'; messageId: string; previewUrl: string | null }
  | { outcome: 'recovered'; messageId: string }
  | { outcome: 'uncertain' }
  | { outcome: 'skipped'; reason: 'not-found' | 'already-final' };

/** Handed to the notifier (Slack) the moment a limit fills or a send is deferred. */
export interface LimitReached {
  userId: string;
  campaignId: string;
  campaignSubject: string;
  senderId: string;
  senderEmail: string;
  /** Time bucket (now / window length). Only used so one bucket produces one alert. */
  window: number;
  /** The limit that bound. */
  limit: number;
  limitKind: 'sender' | 'campaign';
  /** True when this email could not go now and was moved to `resumeAt`. */
  deferred: boolean;
  /** When the next send can happen (epoch ms), if known. */
  resumeAt?: number;
}

/** Handed to the notifier when an email's delivery outcome becomes unknown. */
export interface DeliveryUncertain {
  userId: string;
  emailId: string;
  recipient: string;
  campaignSubject: string;
  senderEmail: string;
  reason: string;
}

export interface EmailProcessorDeps {
  redis: Redis;
  mailer: Mailer;
  /** Called when a limit fills or an email is deferred. Failures never affect sending. */
  onLimitReached?: (info: LimitReached) => Promise<void>;
  /** Called when an email is held as `uncertain`. Failures never affect sending. */
  onDeliveryUncertain?: (info: DeliveryUncertain) => Promise<void>;
  /**
   * Called after every state change of an email (deferred, sending, failed attempt, sent) so the
   * search index follows along. Failures never affect sending.
   */
  onEmailChanged?: (emailId: string) => Promise<void>;
  // Replaceable so tests can control time and skip real waiting.
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  acquireTurn?: (request: TurnRequest) => Promise<TurnDecision>;
  releaseTurn?: (request: ReleaseRequest) => Promise<void>;
}

async function readSentMarker(redis: Redis, emailId: string): Promise<SentDetails | null> {
  const raw = await redis.get(sentKey(emailId));
  if (!raw) return null;
  const parsed = sentMarkerSchema.safeParse(JSON.parse(raw));
  return parsed.success ? parsed.data : null;
}

/**
 * The email-send processor (spec section 8.1). Every state change is a conditional UPDATE, every
 * limit check is one atomic Lua script in Redis, and nothing that matters for correctness lives in
 * this process's memory.
 *
 *   A  crash recovery: a sent marker finishes the bookkeeping; an interrupted send is held
 *   B  the send turn (acquireSendTurn.lua): order, one-at-a-time, the real gap, and the sliding
 *      window limits, all decided at the moment of sending. A full limit defers (never drops).
 *   C  claim the row (exactly one worker wins), mark the send started, send, marker, finalize
 */
export function createEmailProcessor(deps: EmailProcessorDeps) {
  const { redis, mailer, onLimitReached, onDeliveryUncertain, onEmailChanged } = deps;
  const now = deps.now ?? Date.now;
  const sleep = deps.sleep ?? realSleep;
  const acquire = deps.acquireTurn ?? ((request: TurnRequest) => acquireSendTurn(redis, request));
  const release =
    deps.releaseTurn ?? ((request: ReleaseRequest) => releaseSendTurn(redis, request));
  const windowSeconds = env.RATE_LIMIT_WINDOW_SECONDS;
  const windowMs = windowSeconds * 1000;

  /** Runs a side effect (alert, search sync) without ever letting it affect sending. */
  async function quietly(what: string, emailId: string, effect: () => Promise<void>) {
    try {
      await effect();
    } catch (err) {
      logger.error({ emailId, err: describeError(err) }, `${what} failed`);
    }
  }

  const changed = (emailId: string) =>
    quietly('search-index notification', emailId, async () => {
      if (onEmailChanged) await onEmailChanged(emailId);
    });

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
    const status = current?.email.status;
    if (!current || status === 'sent' || status === 'failed' || status === 'uncertain') {
      return { outcome: 'skipped', reason: current ? 'already-final' : 'not-found' } as const;
    }
    const claimedAt = current.email.claimedAt?.getTime() ?? now();
    return delayJob(job, token, Math.max(claimedAt + STALE_CLAIM_MS + 1000, now() + 1000));
  }

  /** Holds the email as `uncertain` and tells its owner. Never sends anything. */
  async function holdUncertain(loaded: EmailForSend, reason: string): Promise<EmailJobResult> {
    const { email, sender } = loaded;
    if (await markUncertain(email.id, reason)) {
      await changed(email.id);
      logger.error({ emailId: email.id, reason }, 'delivery outcome unknown, held for an operator');
      await quietly('uncertain-delivery notification', email.id, async () => {
        await onDeliveryUncertain?.({
          userId: email.userId,
          emailId: email.id,
          recipient: email.recipient,
          campaignSubject: email.subject,
          senderEmail: sender.email,
          reason,
        });
      });
    }
    return { outcome: 'uncertain' };
  }

  function limitInfo(
    loaded: EmailForSend,
    kind: 'sender' | 'campaign',
    deferred: boolean,
    resumeAt?: number,
  ): LimitReached {
    const { email, sender, hourlyLimit } = loaded;
    return {
      userId: email.userId,
      campaignId: email.campaignId,
      campaignSubject: email.subject,
      senderId: sender.id,
      senderEmail: sender.email,
      window: windowOf(now(), windowSeconds),
      limit: kind === 'sender' ? env.MAX_EMAILS_PER_HOUR_PER_SENDER : hourlyLimit,
      limitKind: kind,
      deferred,
      ...(resumeAt === undefined ? {} : { resumeAt }),
    };
  }

  const notify = (info: LimitReached) =>
    quietly('limit-reached notification', '', async () => {
      if (onLimitReached) await onLimitReached(info);
    });

  /**
   * (B) Waits for this email's send turn. Returns when it may send now. Throws DelayedError when
   * the job goes back to BullMQ (deferred by the limit, or a long wait).
   */
  async function takeTurn(
    job: EmailJob,
    token: string | undefined,
    loaded: EmailForSend,
    attempt: string,
  ): Promise<void> {
    const { email, sender, hourlyLimit } = loaded;
    const startedWaiting = now();
    for (;;) {
      const decision = await acquire({
        emailId: email.id,
        senderId: sender.id,
        campaignId: email.campaignId,
        plannedAt: email.originalScheduledAt.getTime(),
        token: attempt,
        campaignLimit: hourlyLimit,
        now: now(),
      });

      switch (decision.kind) {
        case 'acquired':
          if (decision.filled) await notify(limitInfo(loaded, decision.filled, false));
          return;

        case 'wait': {
          if (now() - startedWaiting + decision.waitMs > MAX_IN_JOB_WAIT_MS) {
            await leaveSendLine(redis, sender.id, email.id);
            return delayJob(job, token, now() + Math.max(decision.waitMs, TURN_POLL_MS));
          }
          await sleep(Math.min(decision.waitMs, MAX_POLL_SLEEP_MS));
          continue;
        }

        case 'deferred': {
          const runAt = decision.runAt;
          if (runAt - now() <= SHORT_DEFER_MS) {
            await sleep(Math.max(1, runAt - now()));
            continue;
          }
          await notify(limitInfo(loaded, decision.limit, true, runAt));
          await markDeferred(email.id, new Date(runAt));
          await changed(email.id);
          logger.info(
            { emailId: email.id, runAt, limit: decision.limit },
            'rate limit reached, email deferred (its seat is reserved)',
          );
          return delayJob(job, token, runAt);
        }

        case 'full':
          logger.warn({ emailId: email.id }, 'no free seat within the lookahead, retrying later');
          return delayJob(job, token, now() + windowMs);
      }
    }
  }

  return async function processEmail(job: EmailJob, token?: string): Promise<EmailJobResult> {
    const loaded = await getEmailForSend(job.data.emailId);
    if (!loaded) return { outcome: 'skipped', reason: 'not-found' };
    const { email, body, sender } = loaded;

    // Idempotent no-op: a finished (or held) email is never touched again by the worker.
    if (email.status === 'sent' || email.status === 'failed' || email.status === 'uncertain') {
      return { outcome: 'skipped', reason: 'already-final' };
    }

    // (A) Crash recovery. SMTP accepted this email earlier but the process died before the
    // database was updated, so finish the bookkeeping WITHOUT sending again.
    const marker = await readSentMarker(redis, email.id);
    if (marker) {
      await finalizeSent(email, marker);
      await changed(email.id);
      logger.info({ emailId: email.id }, 'recovered a sent email from its marker, no resend');
      return { outcome: 'recovered', messageId: marker.messageId };
    }

    if (email.status === 'sending') {
      const claimIsStale =
        email.claimedAt !== null && email.claimedAt.getTime() < now() - STALE_CLAIM_MS;
      // Someone else claimed it a moment ago and may be sending right now: wait for a verdict.
      if (!claimIsStale) return waitForClaim(job, token, loaded);
      // Its worker died. If it had already started the SMTP call and left no sent marker, nobody
      // knows whether the message went out: hold it instead of risking a duplicate.
      if (email.sendStartedAt) return holdUncertain(loaded, INTERRUPTED_SEND_REASON);
      // It died before reaching SMTP, so sending now cannot duplicate anything.
    }

    // (B) The send turn. Throws DelayedError when the email has to wait in BullMQ.
    const attempt = randomUUID();
    await takeTurn(job, token, loaded, attempt);

    const releaseTurn = (keepSeat: boolean) =>
      release({
        emailId: email.id,
        senderId: sender.id,
        campaignId: email.campaignId,
        token: attempt,
        finishedAt: now(),
        keepSeat,
      });

    // (C) Claim the row (exactly one worker can win), then record that the send is starting.
    const claimed = await claimForSending(email.id, attempt);
    if (!claimed || !(await markSendStarted(email.id, attempt))) {
      await releaseTurn(false);
      return waitForClaim(job, token, await getEmailForSend(email.id));
    }
    await changed(email.id); // now `sending`

    let result: SendResult;
    try {
      result = await mailer.send(sender, buildMessage({ ...email, body }));
    } catch (err) {
      const verdict = classifySmtpError(err);
      const reason = describeError(err);
      // The seat stays used when the server may have the message; a sure failure gives it back.
      await quietly('send turn release', email.id, () => releaseTurn(verdict === 'uncertain'));

      if (verdict === 'uncertain') {
        await holdUncertain(
          loaded,
          `SMTP gave no answer (${reason}). The server may have accepted the message, so it was ` +
            'not sent again automatically.',
        );
        throw new UnrecoverableError(reason);
      }

      const permanent = verdict === 'permanent';
      const final = permanent || job.attemptsMade + 1 >= (job.opts.attempts ?? 1);
      await markAttemptFailed(email.id, reason, final);
      await changed(email.id);
      logger.warn({ emailId: email.id, permanent, final, err: reason }, 'send failed');
      // BullMQ applies the configured backoff to a plain error and gives up on an unrecoverable one.
      throw permanent ? new UnrecoverableError(reason) : err;
    }

    // SMTP accepted the message. Write the Redis marker FIRST, so a crash from here on cannot
    // lead to a second send, then free the sender for the next email, then record it in Postgres.
    // An error here is NOT a failed send and must not reset the row: the job retries, and step (A)
    // finishes the bookkeeping from the marker.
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
    await quietly('send turn release', email.id, () => releaseTurn(true));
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

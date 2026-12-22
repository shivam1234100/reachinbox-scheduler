import type { Job } from 'bullmq';
import { and, count, eq, inArray } from 'drizzle-orm';
import type { Redis } from 'ioredis';
import { env } from '../../config/env.js';
import { db } from '../../db/client.js';
import { emails, notificationLog } from '../../db/schema.js';
import { decrypt } from '../../lib/crypto.js';
import { describeError } from '../../lib/errors.js';
import { logger } from '../../lib/logger.js';
import { redisKey } from '../../lib/redisKeys.js';
import {
  SLACK_OPS_JOB,
  SLACK_RATE_LIMIT_JOB,
  SLACK_UNCERTAIN_JOB,
  getNotificationQueue,
  type NotificationJobData,
  type OpsAlertData,
  type RateLimitAlertData,
  type UncertainAlertData,
} from '../../queues/notificationQueue.js';
import type { DeliveryUncertain, LimitReached } from '../../workers/email.worker.js';
import { buildOpsMessage, buildRateLimitMessage, buildUncertainMessage } from './messages.js';
import { findConnection, markRevoked } from './repo.js';
import {
  SlackDeliveryError,
  isAllowedWebhookUrl,
  postToWebhook,
  type SlackMessage,
} from './webhook.js';

export type DeliveryResult =
  | { status: 'delivered' }
  /** No (active) Slack connection: not an error, there is simply nobody to tell. */
  | { status: 'skipped'; reason: 'not-connected' }
  /** Slack said the webhook is gone. The connection is now marked revoked. */
  | { status: 'revoked'; reason: string };

export interface DeliverDeps {
  fetchImpl?: typeof fetch;
}

/**
 * Sends one message to the user's Slack. The connection is read from the DATABASE every time,
 * never cached, so disconnecting and reconnecting take effect immediately with no restart.
 * Retryable problems throw (BullMQ retries them); permanent ones are returned.
 */
export async function deliverToUser(
  userId: string,
  message: SlackMessage,
  deps: DeliverDeps = {},
): Promise<DeliveryResult> {
  const connection = await findConnection(userId);
  if (!connection || connection.status !== 'active') {
    logger.info({ userId }, 'skipped: slack not connected');
    return { status: 'skipped', reason: 'not-connected' };
  }

  const url = decrypt(connection.webhookUrlEnc);
  if (!isAllowedWebhookUrl(url)) {
    await markRevoked(userId);
    logger.warn({ userId }, 'slack webhook URL is not an allowed Slack URL, connection revoked');
    return { status: 'revoked', reason: 'webhook URL is not a Slack URL' };
  }

  const outcome = await postToWebhook(url, message, deps.fetchImpl);
  if (outcome.kind === 'delivered') return { status: 'delivered' };
  if (outcome.kind === 'revoked') {
    await markRevoked(userId);
    logger.warn({ userId, reason: outcome.reason }, 'slack webhook is dead, connection revoked');
    return { status: 'revoked', reason: outcome.reason };
  }
  throw new SlackDeliveryError(outcome.reason);
}

/** What stops a second alert for the same limit in the same window. */
export function alertScope(
  data: Pick<RateLimitAlertData, 'limitKind' | 'senderId' | 'campaignId'>,
): string {
  // When the CAMPAIGN limit binds, every sender hits it together: one alert, not one per sender.
  return data.limitKind === 'sender' ? data.senderId : `campaign-${data.campaignId}`;
}

/**
 * Spec 11.2: only the caller that wins `SET NX` enqueues the job, so a window produces one
 * alert however many emails run into the limit, across any number of workers.
 * Returns whether this call queued an alert.
 */
export async function enqueueRateLimitAlert(redis: Redis, info: LimitReached): Promise<boolean> {
  const data: RateLimitAlertData = {
    userId: info.userId,
    campaignId: info.campaignId,
    campaignSubject: info.campaignSubject,
    senderId: info.senderId,
    senderEmail: info.senderEmail,
    window: info.window,
    limit: info.limit,
    limitKind: info.limitKind,
    ...(info.resumeAt === undefined ? {} : { resumeAt: info.resumeAt }),
  };
  const scope = alertScope(data);
  const key = redisKey('slack', 'notified', data.userId, scope, String(data.window));

  const won = await redis.set(key, '1', 'EX', 2 * env.RATE_LIMIT_WINDOW_SECONDS, 'NX');
  if (!won) return false;

  try {
    // A deterministic id is a second line of defence: BullMQ ignores an id that already exists.
    await getNotificationQueue().add(SLACK_RATE_LIMIT_JOB, data, {
      jobId: `slack-rl-${data.userId}-${scope}-${data.window}`,
    });
  } catch (err) {
    await redis.del(key); // nothing was queued, so let the next email try again
    throw err;
  }
  return true;
}

/** One alert per held email (the job id is the email id, so a retry cannot double it). */
export async function enqueueUncertainAlert(info: DeliveryUncertain): Promise<void> {
  const data: UncertainAlertData = { ...info };
  await getNotificationQueue().add(SLACK_UNCERTAIN_JOB, data, {
    jobId: `slack-uncertain-${info.emailId}`,
  });
}

/**
 * Queues an ops alert for one admin when at least one of `problemKeys` has not been reported to
 * them in the last `everySeconds`. Each key is remembered separately, so a problem that comes and
 * goes, or a second problem appearing next to a known one, never floods the channel.
 * Returns whether an alert was queued.
 */
export async function enqueueOpsAlert(
  redis: Redis,
  data: OpsAlertData,
  problemKeys: readonly string[],
  everySeconds: number,
): Promise<boolean> {
  const fresh: string[] = [];
  for (const problem of problemKeys) {
    const key = redisKey('ops', 'notified', data.userId, problem);
    if (await redis.set(key, '1', 'EX', everySeconds, 'NX')) fresh.push(key);
  }
  if (fresh.length === 0) return false;
  try {
    await getNotificationQueue().add(SLACK_OPS_JOB, data);
  } catch (err) {
    await redis.del(...fresh); // nothing was queued, so the next sweep tries again
    throw err;
  }
  return true;
}

async function countPending(campaignId: string): Promise<number> {
  const [row] = await db
    .select({ total: count() })
    .from(emails)
    .where(
      and(eq(emails.campaignId, campaignId), inArray(emails.status, ['scheduled', 'deferred'])),
    );
  return row?.total ?? 0;
}

type AlertJob = Pick<Job<NotificationJobData>, 'name' | 'data' | 'attemptsMade' | 'opts'>;

interface LogEntry {
  userId: string;
  type: string;
  windowKey: string;
  payload: Record<string, unknown>;
}

function logEntryFor(name: string, data: NotificationJobData): LogEntry {
  if (name === SLACK_RATE_LIMIT_JOB) {
    const d = data as RateLimitAlertData;
    return {
      userId: d.userId,
      type: name,
      windowKey: `${alertScope(d)}:${d.window}`,
      payload: {
        campaignId: d.campaignId,
        senderEmail: d.senderEmail,
        limit: d.limit,
        limitKind: d.limitKind,
      },
    };
  }
  if (name === SLACK_UNCERTAIN_JOB) {
    const d = data as UncertainAlertData;
    return { userId: d.userId, type: name, windowKey: d.emailId, payload: { emailId: d.emailId } };
  }
  const d = data as OpsAlertData;
  return { userId: d.userId, type: name, windowKey: d.title, payload: { title: d.title } };
}

async function logOutcome(entry: LogEntry, delivered: boolean, error: string | null) {
  await db.insert(notificationLog).values({ ...entry, delivered, error });
}

async function buildMessageFor(name: string, data: NotificationJobData): Promise<SlackMessage> {
  if (name === SLACK_RATE_LIMIT_JOB) {
    const d = data as RateLimitAlertData;
    return buildRateLimitMessage(d, {
      pending: await countPending(d.campaignId),
      windowSeconds: env.RATE_LIMIT_WINDOW_SECONDS,
    });
  }
  if (name === SLACK_UNCERTAIN_JOB) return buildUncertainMessage(data as UncertainAlertData);
  return buildOpsMessage(data as OpsAlertData);
}

const KNOWN_JOBS = new Set([SLACK_RATE_LIMIT_JOB, SLACK_UNCERTAIN_JOB, SLACK_OPS_JOB]);

/**
 * The notifications worker. A missing or revoked connection finishes quietly (no crash, no
 * retry). A dead webhook marks the connection revoked and also finishes. Anything else throws so
 * BullMQ retries with backoff.
 */
export function createNotificationProcessor(deps: DeliverDeps = {}) {
  return async function processNotification(job: AlertJob): Promise<DeliveryResult['status']> {
    if (!KNOWN_JOBS.has(job.name)) {
      logger.warn({ name: job.name }, 'unknown notification job, ignoring');
      return 'skipped';
    }
    const { data } = job;
    const entry = logEntryFor(job.name, data);

    try {
      const message = await buildMessageFor(job.name, data);
      const result = await deliverToUser(data.userId, message, deps);

      await logOutcome(
        entry,
        result.status === 'delivered',
        result.status === 'delivered'
          ? null
          : result.status === 'skipped'
            ? 'skipped: slack not connected'
            : result.reason,
      );
      return result.status;
    } catch (err) {
      const attempts = job.opts.attempts ?? 1;
      if (job.attemptsMade + 1 >= attempts) {
        await logOutcome(entry, false, `gave up: ${describeError(err)}`).catch(() => undefined);
      }
      throw err;
    }
  };
}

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
  SLACK_RATE_LIMIT_JOB,
  getNotificationQueue,
  type RateLimitAlertData,
} from '../../queues/notificationQueue.js';
import type { LimitReached } from '../../workers/email.worker.js';
import { buildRateLimitMessage } from './messages.js';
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

async function countPending(campaignId: string): Promise<number> {
  const [row] = await db
    .select({ total: count() })
    .from(emails)
    .where(
      and(eq(emails.campaignId, campaignId), inArray(emails.status, ['scheduled', 'deferred'])),
    );
  return row?.total ?? 0;
}

type AlertJob = Pick<Job<RateLimitAlertData>, 'name' | 'data' | 'attemptsMade' | 'opts'>;

async function logOutcome(data: RateLimitAlertData, delivered: boolean, error: string | null) {
  await db.insert(notificationLog).values({
    userId: data.userId,
    type: SLACK_RATE_LIMIT_JOB,
    windowKey: `${alertScope(data)}:${data.window}`,
    payload: {
      campaignId: data.campaignId,
      senderEmail: data.senderEmail,
      limit: data.limit,
      limitKind: data.limitKind,
    },
    delivered,
    error,
  });
}

/**
 * The notifications worker. A missing or revoked connection finishes quietly (no crash, no
 * retry). A dead webhook marks the connection revoked and also finishes. Anything else throws so
 * BullMQ retries with backoff.
 */
export function createNotificationProcessor(deps: DeliverDeps = {}) {
  return async function processNotification(job: AlertJob): Promise<DeliveryResult['status']> {
    if (job.name !== SLACK_RATE_LIMIT_JOB) {
      logger.warn({ name: job.name }, 'unknown notification job, ignoring');
      return 'skipped';
    }
    const { data } = job;

    try {
      const message = buildRateLimitMessage(data, {
        pending: await countPending(data.campaignId),
        windowSeconds: env.RATE_LIMIT_WINDOW_SECONDS,
      });
      const result = await deliverToUser(data.userId, message, deps);

      await logOutcome(
        data,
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
        await logOutcome(data, false, `gave up: ${describeError(err)}`).catch(() => undefined);
      }
      throw err;
    }
  };
}

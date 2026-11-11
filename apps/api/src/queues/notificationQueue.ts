import { Queue } from 'bullmq';
import type { Redis } from 'ioredis';
import { env } from '../config/env.js';
import { closeRedis, createBullConnection } from './connection.js';

export const NOTIFICATION_QUEUE = 'notifications';
export const SLACK_RATE_LIMIT_JOB = 'slack.rateLimitHit';

/**
 * Everything the alert needs. The message itself is built when the job runs, so a retry always
 * shows fresh numbers (for example how many emails are still pending).
 */
export interface RateLimitAlertData {
  userId: string;
  campaignId: string;
  campaignSubject: string;
  senderId: string;
  senderEmail: string;
  /** The window that ran out of seats. */
  window: number;
  limit: number;
  limitKind: 'sender' | 'campaign';
}

const ONE_DAY_S = 24 * 60 * 60;

let queue: Queue<RateLimitAlertData> | undefined;
let connection: Redis | undefined;

/** Created on first use, so importing this module opens no Redis connection. */
export function getNotificationQueue(): Queue<RateLimitAlertData> {
  if (!queue) {
    connection = createBullConnection('reachinbox-queue-notifications');
    queue = new Queue<RateLimitAlertData>(NOTIFICATION_QUEUE, {
      connection,
      prefix: env.QUEUE_PREFIX,
      defaultJobOptions: {
        attempts: env.NOTIFICATION_JOB_ATTEMPTS,
        backoff: { type: 'exponential', delay: env.NOTIFICATION_JOB_BACKOFF_MS },
        removeOnComplete: { age: ONE_DAY_S },
        removeOnFail: { age: 7 * ONE_DAY_S },
      },
    });
    queue.on('error', () => {
      // Connection errors are already logged once per outage by the connection itself.
    });
  }
  return queue;
}

export async function closeNotificationQueue(): Promise<void> {
  const closing = queue;
  const closingConnection = connection;
  queue = undefined;
  connection = undefined;
  await closing?.close();
  if (closingConnection) await closeRedis(closingConnection);
}

import { Queue } from 'bullmq';
import type { Redis } from 'ioredis';
import { env } from '../config/env.js';
import { closeRedis, createBullConnection } from './connection.js';

export const NOTIFICATION_QUEUE = 'notifications';
export const SLACK_RATE_LIMIT_JOB = 'slack.rateLimitHit';
export const SLACK_UNCERTAIN_JOB = 'slack.deliveryUncertain';
export const SLACK_OPS_JOB = 'slack.opsAlert';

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
  /** Time bucket (epoch / window length). Only used so one bucket produces one alert. */
  window: number;
  limit: number;
  limitKind: 'sender' | 'campaign';
  /** When sending resumes (epoch ms), when the email that hit the limit was deferred. */
  resumeAt?: number;
}

/** An email whose delivery outcome is unknown, so it is held instead of being sent again. */
export interface UncertainAlertData {
  userId: string;
  emailId: string;
  recipient: string;
  campaignSubject: string;
  senderEmail: string;
  reason: string;
}

/** An operational problem found by the maintenance sweep. Goes to every admin's Slack. */
export interface OpsAlertData {
  userId: string;
  /** Short title, for example "Emails are overdue". */
  title: string;
  lines: string[];
}

export type NotificationJobData = RateLimitAlertData | UncertainAlertData | OpsAlertData;

const ONE_DAY_S = 24 * 60 * 60;

let queue: Queue<NotificationJobData> | undefined;
let connection: Redis | undefined;

/** Created on first use, so importing this module opens no Redis connection. */
export function getNotificationQueue(): Queue<NotificationJobData> {
  if (!queue) {
    connection = createBullConnection('reachinbox-queue-notifications');
    queue = new Queue<NotificationJobData>(NOTIFICATION_QUEUE, {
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

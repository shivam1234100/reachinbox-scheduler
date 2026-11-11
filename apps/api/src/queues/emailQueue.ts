import { Queue } from 'bullmq';
import type { Redis } from 'ioredis';
import { env } from '../config/env.js';
import { createBullConnection, closeRedis } from './connection.js';

export const EMAIL_QUEUE = 'email-send';

export interface EmailJobData {
  emailId: string;
  /** The rate-limit window this job has reserved a seat in (Phase 3). */
  reservedWindow?: number;
}

/** Spec section 8: jobs are processed in chunks of 500 when enqueued in bulk. */
const ENQUEUE_CHUNK = 500;
const SEVEN_DAYS_S = 7 * 24 * 60 * 60;
const THIRTY_DAYS_S = 30 * 24 * 60 * 60;

/** `email-<uuid>`: BullMQ rejects job ids that contain ":" or are all digits. */
export const jobIdFor = (emailId: string): string => `email-${emailId}`;

let queue: Queue<EmailJobData> | undefined;
let connection: Redis | undefined;

/** Created on first use, so importing this module opens no Redis connection. */
export function getEmailQueue(): Queue<EmailJobData> {
  if (!queue) {
    connection = createBullConnection('reachinbox-queue-email');
    queue = new Queue<EmailJobData>(EMAIL_QUEUE, {
      connection,
      prefix: env.QUEUE_PREFIX,
      defaultJobOptions: {
        attempts: env.EMAIL_JOB_ATTEMPTS,
        backoff: { type: 'exponential', delay: env.EMAIL_JOB_BACKOFF_MS },
        removeOnComplete: { age: SEVEN_DAYS_S },
        removeOnFail: { age: THIRTY_DAYS_S },
      },
    });
    queue.on('error', () => {
      // Connection errors are already logged once per outage by the connection itself.
    });
  }
  return queue;
}

export interface EnqueueRow {
  emailId: string;
  jobId: string;
  scheduledAt: Date;
}

/**
 * One delayed job per email, in chunks. Job ids are deterministic, so adding an id that
 * already exists is ignored by BullMQ. That is what makes retries and reconciliation safe.
 */
export async function enqueueEmails(rows: readonly EnqueueRow[], now = Date.now()): Promise<void> {
  const emailQueue = getEmailQueue();
  for (let i = 0; i < rows.length; i += ENQUEUE_CHUNK) {
    const chunk = rows.slice(i, i + ENQUEUE_CHUNK);
    await emailQueue.addBulk(
      chunk.map((row) => ({
        name: 'send',
        data: { emailId: row.emailId },
        opts: { jobId: row.jobId, delay: Math.max(0, row.scheduledAt.getTime() - now) },
      })),
    );
  }
}

export async function closeQueues(): Promise<void> {
  const closing = queue;
  const closingConnection = connection;
  queue = undefined;
  connection = undefined;
  await closing?.close();
  if (closingConnection) await closeRedis(closingConnection);
}

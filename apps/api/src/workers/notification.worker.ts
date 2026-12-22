import { Worker } from 'bullmq';
import { env } from '../config/env.js';
import { describeError } from '../lib/errors.js';
import { logger } from '../lib/logger.js';
import { createNotificationProcessor } from '../modules/slack/notifier.js';
import { closeRedis, createBullConnection } from '../queues/connection.js';
import { NOTIFICATION_QUEUE, type NotificationJobData } from '../queues/notificationQueue.js';

export interface NotificationWorkerHandle {
  worker: Worker<NotificationJobData>;
  close(): Promise<void>;
}

/** Delivers the queued Slack alerts. A missing connection is a quiet success, never a retry loop. */
export function createNotificationWorker(
  deps: Parameters<typeof createNotificationProcessor>[0] = {},
): NotificationWorkerHandle {
  const connection = createBullConnection('reachinbox-worker-notifications');
  const worker = new Worker<NotificationJobData>(
    NOTIFICATION_QUEUE,
    createNotificationProcessor(deps),
    {
      connection,
      prefix: env.QUEUE_PREFIX,
      concurrency: env.WORKER_CONCURRENCY,
    },
  );

  worker.on('failed', (job, err) =>
    logger.warn({ jobId: job?.id, err: describeError(err) }, 'notification job failed'),
  );
  worker.on('error', (err) =>
    logger.error({ err: describeError(err) }, 'notification worker error'),
  );

  return {
    worker,
    async close() {
      await worker.close();
      await closeRedis(connection);
    },
  };
}

import { env } from './config/env.js';
import { pool } from './db/client.js';
import { describeError } from './lib/errors.js';
import { logger } from './lib/logger.js';
import { createMailer } from './lib/mailer.js';
import { closeRedis, redis } from './lib/redis.js';
import { registerShutdown } from './lib/shutdown.js';
import { withTimeout } from './lib/timeout.js';
import { relayPending } from './modules/outbox/relay.js';
import { notifySearchIndex } from './modules/search/sync.js';
import { enqueueRateLimitAlert, enqueueUncertainAlert } from './modules/slack/notifier.js';
import { closeQueues } from './queues/emailQueue.js';
import { closeMaintenanceQueue, scheduleNextSweep } from './queues/maintenanceQueue.js';
import { closeNotificationQueue } from './queues/notificationQueue.js';
import { closeSearchQueue } from './queues/searchQueue.js';
import { createEmailWorker } from './workers/email.worker.js';
import { createMaintenanceWorker } from './workers/maintenance.worker.js';
import { createNotificationWorker } from './workers/notification.worker.js';
import { createSearchWorker } from './workers/search.worker.js';
import { reconcile } from './workers/reconcile.js';

/** The worker is useless without Redis and Postgres, so it fails fast with a clear message. */
async function assertDependencies(): Promise<void> {
  const checks: Array<[string, string, () => Promise<unknown>]> = [
    ['Redis', env.REDIS_URL, () => redis.ping()],
    ['Postgres', env.DATABASE_URL, () => pool.query('select 1')],
  ];
  for (const [name, url, probe] of checks) {
    try {
      await withTimeout(probe(), env.HEALTH_CHECK_TIMEOUT_MS, name);
    } catch (err) {
      // Print host:port only, never the full URL (it can carry a password).
      throw new Error(
        `Cannot reach ${name} at ${new URL(url).host}. Is Docker running? Try: npm run infra:up`,
        { cause: err },
      );
    }
  }
}

async function main(): Promise<void> {
  await assertDependencies();

  // On boot, before taking jobs: queue any campaign whose outbox entry is still pending, then make
  // sure every email that still has to go out has a live job. Overdue jobs then run straight
  // away, in order. After boot the same repairs run in the maintenance sweep, a BullMQ delayed job
  // that schedules its own successor (no cron, no timers).
  await relayPending();
  await reconcile({ redis });
  await scheduleNextSweep();

  const mailer = createMailer();
  const notificationWorker = createNotificationWorker();
  const searchWorker = createSearchWorker();
  const emailWorker = createEmailWorker({
    redis,
    mailer,
    // The moment a window fills or an email is deferred: queue ONE Slack alert for that window.
    onLimitReached: async (info) => void (await enqueueRateLimitAlert(redis, info)),
    // An email whose delivery is unknown is held, and its owner is told on Slack.
    onDeliveryUncertain: enqueueUncertainAlert,
    // Every state change goes to the search-index queue. It is only a Redis write, so it never
    // waits on Elasticsearch: sending carries on while Elasticsearch is down.
    onEmailChanged: (emailId) => notifySearchIndex([emailId]),
  });

  const maintenanceWorker = createMaintenanceWorker(redis);

  // Closers run in order: stop taking jobs and let the running ones finish, then close the
  // SMTP pools and the connections the jobs were using.
  registerShutdown('worker', [
    { name: 'email worker', close: () => emailWorker.close() },
    { name: 'notification worker', close: () => notificationWorker.close() },
    { name: 'search worker', close: () => searchWorker.close() },
    { name: 'maintenance worker', close: () => maintenanceWorker.close() },
    { name: 'smtp pools', close: () => mailer.close() },
    { name: 'queues', close: closeQueues },
    { name: 'notification queue', close: closeNotificationQueue },
    { name: 'search queue', close: closeSearchQueue },
    { name: 'maintenance queue', close: closeMaintenanceQueue },
    { name: 'postgres', close: () => pool.end() },
    { name: 'redis', close: () => closeRedis(redis) },
  ]);

  logger.info(
    { concurrency: env.WORKER_CONCURRENCY, queuePrefix: env.QUEUE_PREFIX },
    'worker ready: email-send, notifications, search-index, maintenance',
  );
}

main().catch((err: Error) => {
  logger.fatal({ reason: err.cause ? describeError(err.cause) : undefined }, err.message);
  process.exit(1);
});

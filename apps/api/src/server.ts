import { createApp } from './app.js';
import { env } from './config/env.js';
import { pool } from './db/client.js';
import { es } from './lib/elastic.js';
import { describeError } from './lib/errors.js';
import { logger } from './lib/logger.js';
import { closeRedis, redis } from './lib/redis.js';
import { registerShutdown } from './lib/shutdown.js';
import { runHealthChecks } from './modules/health/routes.js';
import { ensureEmailsIndex } from './modules/search/indexAdmin.js';
import { closeQueues } from './queues/emailQueue.js';
import { closeMaintenanceQueue } from './queues/maintenanceQueue.js';
import { closeNotificationQueue } from './queues/notificationQueue.js';
import { closeSearchQueue } from './queues/searchQueue.js';

const app = createApp();

const server = app.listen(env.API_PORT, () => {
  logger.info({ port: env.API_PORT, nodeEnv: env.NODE_ENV }, 'api listening');
  logger.info(`bull board: http://localhost:${env.API_PORT}${env.BULL_BOARD_PATH}`);
  // Informational only: the API stays up when a dependency is down, /health reports it.
  void runHealthChecks().then((checks) => logger.info({ checks }, 'dependency check'));
  // Create the search index if it is missing (spec section 13). If Elasticsearch is down the API
  // still starts: the search worker and the search endpoint create the index when they need it.
  ensureEmailsIndex().then(
    (created) =>
      logger.info(
        { index: env.ES_EMAILS_INDEX },
        created ? 'search index created' : 'search index ready',
      ),
    (err: Error) =>
      logger.warn(
        { err: describeError(err) },
        'search index not checked: Elasticsearch unavailable',
      ),
  );
});

server.on('error', (err: NodeJS.ErrnoException) => {
  logger.fatal({ code: err.code, err: err.message }, 'api failed to start');
  process.exit(1);
});

registerShutdown('api', [
  {
    name: 'http server',
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
        server.closeIdleConnections();
      }),
  },
  { name: 'queues', close: closeQueues },
  { name: 'notification queue', close: closeNotificationQueue },
  { name: 'search queue', close: closeSearchQueue },
  { name: 'maintenance queue', close: closeMaintenanceQueue },
  { name: 'postgres', close: () => pool.end() },
  { name: 'redis', close: () => closeRedis(redis) },
  { name: 'elasticsearch', close: () => es.close() },
]);

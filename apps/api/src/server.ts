import { createApp } from './app.js';
import { env } from './config/env.js';
import { pool } from './db/client.js';
import { es } from './lib/elastic.js';
import { logger } from './lib/logger.js';
import { closeRedis, redis } from './lib/redis.js';
import { registerShutdown } from './lib/shutdown.js';
import { runHealthChecks } from './modules/health/routes.js';

const app = createApp();

const server = app.listen(env.API_PORT, () => {
  logger.info({ port: env.API_PORT, nodeEnv: env.NODE_ENV }, 'api listening');
  // Informational only: the API stays up when a dependency is down, /health reports it.
  void runHealthChecks().then((checks) => logger.info({ checks }, 'dependency check'));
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
  { name: 'postgres', close: () => pool.end() },
  { name: 'redis', close: () => closeRedis(redis) },
  { name: 'elasticsearch', close: () => es.close() },
]);

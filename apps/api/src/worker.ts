import { env } from './config/env.js';
import { pool } from './db/client.js';
import { describeError } from './lib/errors.js';
import { logger } from './lib/logger.js';
import { closeRedis, redis } from './lib/redis.js';
import { registerShutdown } from './lib/shutdown.js';
import { withTimeout } from './lib/timeout.js';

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

  // Closers run in order. Phase 2 registers the BullMQ workers first so that in-flight jobs
  // finish before the connections below are closed.
  registerShutdown('worker', [
    { name: 'postgres', close: () => pool.end() },
    { name: 'redis', close: () => closeRedis(redis) },
  ]);

  // The open Redis connection keeps this process alive until the workers exist.
  logger.info(
    { concurrency: env.WORKER_CONCURRENCY },
    'worker ready, no processors registered yet (added in Phase 2)',
  );
}

main().catch((err: Error) => {
  logger.fatal({ reason: err.cause ? describeError(err.cause) : undefined }, err.message);
  process.exit(1);
});

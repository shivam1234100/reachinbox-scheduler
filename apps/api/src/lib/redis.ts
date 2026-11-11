import { Redis } from 'ioredis';
import { env } from '../config/env.js';
import { describeError } from './errors.js';
import { logger } from './logger.js';

/**
 * ioredis emits an error on every failed reconnect attempt. Warn once per outage, log the
 * retries at debug level, and say so when the connection comes back.
 */
export function attachErrorLogging(client: Redis, name: string): void {
  let failing = false;
  client.on('error', (err) => {
    const reason = describeError(err);
    if (failing) {
      logger.debug({ client: name, err: reason }, 'redis still unreachable');
    } else {
      failing = true;
      logger.warn({ client: name, err: reason }, 'redis error, retrying in the background');
    }
  });
  client.on('ready', () => {
    if (failing) logger.info({ client: name }, 'redis connection restored');
    failing = false;
  });
}

/**
 * Client for application commands (counters, markers, Lua scripts).
 * BullMQ gets its own connections (queues/connection.ts) and never shares this one.
 */
export function createRedis(name: string): Redis {
  const client = new Redis(env.REDIS_URL, {
    connectionName: name,
    lazyConnect: true, // connect on first command, so importing this module opens no socket
    maxRetriesPerRequest: 3,
  });
  attachErrorLogging(client, name);
  return client;
}

export const redis = createRedis('reachinbox-app');

/** Waits for in-flight commands when connected, otherwise just drops the socket. */
export async function closeRedis(client: Redis): Promise<void> {
  if (client.status === 'ready') await client.quit();
  else client.disconnect();
}

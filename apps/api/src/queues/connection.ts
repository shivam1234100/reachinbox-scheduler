import { Redis } from 'ioredis';
import { env } from '../config/env.js';
import { attachErrorLogging, closeRedis } from '../lib/redis.js';

/**
 * A dedicated connection for BullMQ. BullMQ requires `maxRetriesPerRequest: null` so that
 * its blocking commands survive a Redis restart instead of throwing.
 */
export function createBullConnection(name: string): Redis {
  const connection = new Redis(env.REDIS_URL, {
    connectionName: name,
    maxRetriesPerRequest: null,
  });
  attachErrorLogging(connection, name);
  return connection;
}

export { closeRedis };

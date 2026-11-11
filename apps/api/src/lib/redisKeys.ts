import { env } from '../config/env.js';

/**
 * Every application key in Redis goes through here, so a different REDIS_KEY_PREFIX gives a
 * completely separate keyspace. Tests rely on that: they run against the same Redis as
 * development but can never read or delete a development key.
 */
export const redisKey = (...parts: string[]): string => [env.REDIS_KEY_PREFIX, ...parts].join(':');

import { afterAll, describe, expect, it } from 'vitest';
import { redis } from '../src/lib/redis.js';
import { redisKey } from '../src/lib/redisKeys.js';
import { resetRedisKeys } from './helpers.js';

afterAll(resetRedisKeys);

describe('redisKey', () => {
  it('puts every application key under REDIS_KEY_PREFIX (ri-test in tests)', () => {
    expect(redisKey('sent', 'abc')).toBe('ri-test:sent:abc');
    expect(redisKey('rl', 's', 'x', '5')).toBe('ri-test:rl:s:x:5');
  });
});

describe('resetRedisKeys', () => {
  it('deletes test-prefixed keys and leaves other keys alone', async () => {
    const mine = redisKey('scratch', 'one');
    const foreign = 'ri:scratch:keep-me'; // a development-style key outside the test prefix
    await redis.set(mine, '1', 'EX', 60);
    await redis.set(foreign, '1', 'EX', 60);

    await resetRedisKeys();

    expect(await redis.get(mine)).toBeNull();
    expect(await redis.get(foreign)).toBe('1');
    await redis.del(foreign);
  });
});

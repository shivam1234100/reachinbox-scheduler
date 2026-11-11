import { Redis } from 'ioredis';
import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { env } from '../src/config/env.js';
import { redis } from '../src/lib/redis.js';
import { redisKey } from '../src/lib/redisKeys.js';
import { reserveGapSlot } from '../src/rateLimit/throttle.js';
import { resetRedisKeys } from './helpers.js';

const GAP = 2000;

beforeAll(resetRedisKeys);
afterEach(resetRedisKeys);
afterAll(resetRedisKeys);

describe('reserveGapSlot (Lua)', () => {
  it('lets the first send go straight away', async () => {
    const now = Date.now();
    expect(await reserveGapSlot(redis, randomUUID(), now, GAP)).toBe(now);
  });

  it('puts the next send one gap after the previous one', async () => {
    const sender = randomUUID();
    const now = Date.now();
    expect(await reserveGapSlot(redis, sender, now, GAP)).toBe(now);
    expect(await reserveGapSlot(redis, sender, now, GAP)).toBe(now + GAP);
    expect(await reserveGapSlot(redis, sender, now, GAP)).toBe(now + 2 * GAP);
  });

  it('gives N concurrent callers strictly increasing slots at least one gap apart', async () => {
    const sender = randomUUID();
    const now = Date.now();
    const slots = await Promise.all(
      Array.from({ length: 30 }, () => reserveGapSlot(redis, sender, now, GAP)),
    );
    const sorted = [...slots].sort((a, b) => a - b);

    expect(new Set(slots).size).toBe(30); // all distinct: nobody shares a slot
    for (let i = 1; i < sorted.length; i += 1) {
      expect(sorted[i]! - sorted[i - 1]!).toBeGreaterThanOrEqual(GAP);
    }
    expect(sorted[0]).toBe(now);
    expect(sorted[29]).toBe(now + 29 * GAP); // and no slot is wasted
  });

  it('holds across separate connections (separate worker processes)', async () => {
    const clients = Array.from({ length: 4 }, () => new Redis(env.REDIS_URL));
    try {
      const sender = randomUUID();
      const now = Date.now();
      const slots = await Promise.all(
        Array.from({ length: 40 }, (_, i) =>
          reserveGapSlot(clients[i % clients.length]!, sender, now, GAP),
        ),
      );
      const sorted = [...slots].sort((a, b) => a - b);
      expect(new Set(slots).size).toBe(40);
      expect(sorted[39]! - sorted[0]!).toBe(39 * GAP);
    } finally {
      await Promise.all(clients.map((c) => c.quit()));
    }
  });

  it('forgets the past: after a long pause the next send goes straight away', async () => {
    const sender = randomUUID();
    const now = Date.now();
    await reserveGapSlot(redis, sender, now, GAP);
    const later = now + 10 * 60_000;
    expect(await reserveGapSlot(redis, sender, later, GAP)).toBe(later);
  });

  it('never moves backwards when a caller has an older clock', async () => {
    const sender = randomUUID();
    const now = Date.now();
    await reserveGapSlot(redis, sender, now, GAP);
    const skewed = await reserveGapSlot(redis, sender, now - 5000, GAP);
    expect(skewed).toBe(now + GAP);
  });

  it('keeps senders independent, so different senders send in parallel', async () => {
    const now = Date.now();
    const slots = await Promise.all(
      Array.from({ length: 5 }, () => reserveGapSlot(redis, randomUUID(), now, GAP)),
    );
    expect(new Set(slots)).toEqual(new Set([now]));
  });

  it('works with a gap of zero', async () => {
    const sender = randomUUID();
    const now = Date.now();
    expect(await reserveGapSlot(redis, sender, now, 0)).toBe(now);
    expect(await reserveGapSlot(redis, sender, now, 0)).toBe(now);
  });

  it('expires its own key (the gap plus a minute after the slot)', async () => {
    const sender = randomUUID();
    await reserveGapSlot(redis, sender, Date.now(), GAP);
    const ttlMs = await redis.pttl(redisKey('gap', sender));
    expect(ttlMs).toBeGreaterThan(0);
    expect(ttlMs).toBeLessThanOrEqual(GAP + 60_000);
  });
});

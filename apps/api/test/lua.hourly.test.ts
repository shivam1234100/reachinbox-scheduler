import { Redis } from 'ioredis';
import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { env } from '../src/config/env.js';
import { redis } from '../src/lib/redis.js';
import { redisKey } from '../src/lib/redisKeys.js';
import { windowOf } from '../src/lib/time.js';
import {
  reserveSeat,
  type LimiterConfig,
  type SeatRequest,
} from '../src/rateLimit/hourlyLimiter.js';
import { resetRedisKeys } from './helpers.js';

const WINDOW_SECONDS = 3600;
const config = (over: Partial<LimiterConfig> = {}): LimiterConfig => ({
  prefix: redisKey('rl'),
  windowSeconds: WINDOW_SECONDS,
  maxLookahead: 720,
  ...over,
});

// Keys expire at an absolute time computed from the window, so tests must use real windows.
const W = windowOf(Date.now(), WINDOW_SECONDS);

const request = (over: Partial<SeatRequest> = {}): SeatRequest => ({
  senderId: randomUUID(),
  campaignId: randomUUID(),
  startWindow: W,
  senderLimit: 100,
  campaignLimit: 100,
  ...over,
});

beforeAll(resetRedisKeys);
afterEach(resetRedisKeys);
afterAll(resetRedisKeys);

describe('reserveHourlySlot (Lua)', () => {
  it('hands out seats in order until the limit, then moves to the next window', async () => {
    const req = request({ senderLimit: 3 });
    const seats = [];
    for (let i = 0; i < 5; i += 1) seats.push(await reserveSeat(redis, req, config()));

    expect(seats.map((s) => [s!.window, s!.seat])).toEqual([
      [W, 0],
      [W, 1],
      [W, 2],
      [W + 1, 0],
      [W + 1, 1],
    ]);
  });

  it('flags the seat that fills a window, so the alert fires at that moment', async () => {
    const req = request({ senderLimit: 3 });
    const flags = [];
    for (let i = 0; i < 4; i += 1) flags.push((await reserveSeat(redis, req, config()))!.filled);
    expect(flags).toEqual([false, false, true, false]); // 3rd seat fills window W; W+1 has room
  });

  it('the campaign limit binds when it is lower than the sender limit', async () => {
    const req = request({ senderLimit: 10, campaignLimit: 2 });
    const windows = [];
    for (let i = 0; i < 3; i += 1) windows.push((await reserveSeat(redis, req, config()))!.window);
    expect(windows).toEqual([W, W, W + 1]);
  });

  it('the sender limit binds when it is lower than the campaign limit', async () => {
    const req = request({ senderLimit: 2, campaignLimit: 10 });
    const windows = [];
    for (let i = 0; i < 3; i += 1) windows.push((await reserveSeat(redis, req, config()))!.window);
    expect(windows).toEqual([W, W, W + 1]);
  });

  it('the effective limit is min(sender, campaign), and the flag shows whichever fills first', async () => {
    const campaignBinds = request({ senderLimit: 5, campaignLimit: 2 });
    await reserveSeat(redis, campaignBinds, config());
    expect((await reserveSeat(redis, campaignBinds, config()))!.filled).toBe(true);

    const senderBinds = request({ senderLimit: 2, campaignLimit: 5 });
    await reserveSeat(redis, senderBinds, config());
    expect((await reserveSeat(redis, senderBinds, config()))!.filled).toBe(true);
  });

  it('two campaigns share a sender, so the sender limit applies across them', async () => {
    const senderId = randomUUID();
    const a = request({ senderId, senderLimit: 3 });
    const b = request({ senderId, senderLimit: 3 }); // a different campaign, the same sender
    const results = [
      await reserveSeat(redis, a, config()),
      await reserveSeat(redis, a, config()),
      await reserveSeat(redis, b, config()), // takes the last seat in W
      await reserveSeat(redis, b, config()), // sender is full, so W+1
    ];
    expect(results.map((r) => r!.window)).toEqual([W, W, W, W + 1]);
    expect(results.map((r) => r!.seat)).toEqual([0, 1, 2, 0]); // seat = the SENDER's count
  });

  it('one campaign spans senders, so the campaign limit applies across them', async () => {
    const campaignId = randomUUID();
    const first = request({ campaignId, campaignLimit: 2 });
    const second = request({ campaignId, campaignLimit: 2 }); // another sender, same campaign
    const results = [
      await reserveSeat(redis, first, config()),
      await reserveSeat(redis, second, config()),
      await reserveSeat(redis, first, config()),
    ];
    expect(results.map((r) => r!.window)).toEqual([W, W, W + 1]);
  });

  it('senders are independent: a full sender does not slow another one', async () => {
    const full = request({ senderLimit: 1 });
    await reserveSeat(redis, full, config());
    expect((await reserveSeat(redis, full, config()))!.window).toBe(W + 1);

    const other = request({ senderLimit: 1 });
    expect((await reserveSeat(redis, other, config()))!.window).toBe(W);
  });

  it('never exceeds the limit under 50 concurrent reservations (and uses every seat)', async () => {
    const req = request({ senderLimit: 20, campaignLimit: 20 });
    const seats = await Promise.all(
      Array.from({ length: 50 }, () => reserveSeat(redis, req, config())),
    );

    const perWindow = new Map<number, number[]>();
    for (const seat of seats) {
      const list = perWindow.get(seat!.window) ?? [];
      list.push(seat!.seat);
      perWindow.set(seat!.window, list);
    }
    expect([...perWindow.keys()].sort()).toEqual([W, W + 1, W + 2]);
    expect(perWindow.get(W)).toHaveLength(20);
    expect(perWindow.get(W + 1)).toHaveLength(20);
    expect(perWindow.get(W + 2)).toHaveLength(10);
    // every seat index in a window is handed out exactly once
    for (const list of perWindow.values()) {
      expect([...list].sort((x, y) => x - y)).toEqual(list.map((_, i) => i));
    }
    // and the counters in Redis agree
    const counter = async (w: number) =>
      Number(await redis.get(`${config().prefix}:s:${req.senderId}:${w}`));
    expect([await counter(W), await counter(W + 1), await counter(W + 2)]).toEqual([20, 20, 10]);
  });

  it('stays exact when the callers are separate connections (separate worker processes)', async () => {
    const clients = Array.from({ length: 4 }, () => new Redis(env.REDIS_URL));
    try {
      const req = request({ senderLimit: 15, campaignLimit: 15 });
      const seats = await Promise.all(
        Array.from({ length: 60 }, (_, i) =>
          reserveSeat(clients[i % clients.length]!, req, config()),
        ),
      );
      const counts = new Map<number, number>();
      for (const seat of seats) counts.set(seat!.window, (counts.get(seat!.window) ?? 0) + 1);
      expect([...counts.entries()].sort(([a], [b]) => a - b)).toEqual([
        [W, 15],
        [W + 1, 15],
        [W + 2, 15],
        [W + 3, 15],
      ]);
    } finally {
      await Promise.all(clients.map((c) => c.quit()));
    }
  });

  it('gives up with null when nothing is free within the lookahead', async () => {
    const req = request({ senderLimit: 1 });
    const small = config({ maxLookahead: 2 }); // windows W, W+1 and W+2
    const results = [];
    for (let i = 0; i < 4; i += 1) results.push(await reserveSeat(redis, req, small));

    expect(results.slice(0, 3).map((r) => r!.window)).toEqual([W, W + 1, W + 2]);
    expect(results[3]).toBeNull();
  });

  it('starts looking at the window it is given', async () => {
    const req = request({ startWindow: W + 5 });
    expect((await reserveSeat(redis, req, config()))!.window).toBe(W + 5);
  });

  it('counters expire on their own, about a day after their window', async () => {
    const req = request();
    await reserveSeat(redis, req, config());
    const ttl = await redis.ttl(`${config().prefix}:s:${req.senderId}:${W}`);
    // EXPIREAT (window + 2) * windowSec + 86400
    expect(ttl).toBeGreaterThan(86_400);
    expect(ttl).toBeLessThanOrEqual(86_400 + 2 * WINDOW_SECONDS);
  });

  it('keys live under the configured prefix', async () => {
    const req = request();
    await reserveSeat(redis, req, config());
    expect(await redis.exists(`ri-test:rl:s:${req.senderId}:${W}`)).toBe(1);
    expect(await redis.exists(`ri-test:rl:c:${req.campaignId}:${W}`)).toBe(1);
  });
});

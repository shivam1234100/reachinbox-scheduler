import { Redis } from 'ioredis';
import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { env } from '../src/config/env.js';
import { redis } from '../src/lib/redis.js';
import {
  LINE_STALE_MS,
  acquireSendTurn,
  releaseSendTurn,
  turnKeys,
  type TurnConfig,
  type TurnRequest,
} from '../src/rateLimit/sendTurn.js';
import { resetRedisKeys } from './helpers.js';

const W = 10_000;
const GAP = 1_000;
const config = (over: Partial<TurnConfig> = {}): TurnConfig => ({
  gapMs: GAP,
  windowMs: W,
  senderLimit: 3,
  horizonMs: 100 * W,
  lockTtlMs: 5_000,
  ...over,
});

const T = Date.now();

const turn = (over: Partial<TurnRequest> = {}): TurnRequest => ({
  emailId: randomUUID(),
  senderId: 'sender-a',
  campaignId: 'campaign-a',
  plannedAt: T,
  token: randomUUID(),
  campaignLimit: 100,
  now: T,
  ...over,
});

/** Acquire, then release straight away (the SMTP exchange took no time). */
async function sendAt(now: number, over: Partial<TurnRequest> = {}, cfg = config()) {
  const req = turn({ now, ...over });
  const decision = await acquireSendTurn(redis, req, cfg);
  if (decision.kind === 'acquired') {
    await releaseSendTurn(
      redis,
      {
        emailId: req.emailId,
        senderId: req.senderId,
        campaignId: req.campaignId,
        token: req.token,
        finishedAt: now,
        keepSeat: true,
      },
      cfg,
    );
  }
  return decision;
}

beforeAll(resetRedisKeys);
afterEach(resetRedisKeys);
afterAll(resetRedisKeys);

describe('acquireSendTurn (Lua): the sliding window', () => {
  it('lets sends through up to the limit, flagging the one that fills it', async () => {
    expect(await sendAt(T)).toEqual({ kind: 'acquired', filled: null });
    expect(await sendAt(T + GAP)).toEqual({ kind: 'acquired', filled: null });
    expect(await sendAt(T + 2 * GAP)).toEqual({ kind: 'acquired', filled: 'sender' });
  });

  it('defers the next send to the moment the oldest one leaves the rolling window', async () => {
    for (let i = 0; i < 3; i += 1) await sendAt(T + i * GAP);
    expect(await sendAt(T + 3 * GAP)).toEqual({ kind: 'deferred', runAt: T + W, limit: 'sender' });
  });

  it('never allows a burst across a window boundary (the fixed-window weakness)', async () => {
    // Three sends at the very end of what a fixed window would call "this hour"...
    const end = T + 7_000;
    for (let i = 0; i < 3; i += 1) await sendAt(end + i * GAP);
    // ...and the "next hour" starting a moment later still sees them.
    const nextFixedWindow = end + 3 * GAP;
    const decision = await sendAt(nextFixedWindow);
    expect(decision).toEqual({ kind: 'deferred', runAt: end + W, limit: 'sender' });
  });

  it("counts a deferred email's reserved seat, so a later email cannot take its place", async () => {
    for (let i = 0; i < 3; i += 1) await sendAt(T + i * GAP);
    const first = await sendAt(T + 3 * GAP, { plannedAt: T + 3 });
    expect(first).toEqual({ kind: 'deferred', runAt: T + W, limit: 'sender' });
    const second = await sendAt(T + 4 * GAP, { plannedAt: T + 4 });
    expect(second.kind).toBe('deferred');
    expect((second as { runAt: number }).runAt).toBe(T + GAP + W); // after the first one's seat
  });

  it('lets the deferred email use its own seat when it wakes up', async () => {
    for (let i = 0; i < 3; i += 1) await sendAt(T + i * GAP);
    const emailId = randomUUID();
    expect((await sendAt(T + 3 * GAP, { emailId })).kind).toBe('deferred');
    expect(await sendAt(T + W, { emailId })).toEqual({ kind: 'acquired', filled: 'sender' });
  });

  it('applies the campaign limit across senders', async () => {
    const campaign = { campaignId: 'shared', campaignLimit: 2 };
    expect((await sendAt(T, { ...campaign, senderId: 's1' })).kind).toBe('acquired');
    expect(await sendAt(T + 10, { ...campaign, senderId: 's2' })).toEqual({
      kind: 'acquired',
      filled: 'campaign',
    });
    expect(await sendAt(T + 20, { ...campaign, senderId: 's3' })).toEqual({
      kind: 'deferred',
      runAt: T + W,
      limit: 'campaign',
    });
  });

  it('keeps senders independent', async () => {
    for (let i = 0; i < 3; i += 1) await sendAt(T + i * GAP, { senderId: 'busy' });
    expect((await sendAt(T + 3 * GAP, { senderId: 'busy' })).kind).toBe('deferred');
    expect((await sendAt(T + 3 * GAP, { senderId: 'idle' })).kind).toBe('acquired');
  });

  it('reports "full" when nothing is free within the lookahead', async () => {
    const tight = config({ horizonMs: 1_000 });
    for (let i = 0; i < 3; i += 1) await sendAt(T + i * GAP, {}, tight);
    expect((await sendAt(T + 3 * GAP, {}, tight)).kind).toBe('full');
  });

  it('gives a seat back when the attempt certainly did not reach the server', async () => {
    const req = turn();
    expect((await acquireSendTurn(redis, req, config())).kind).toBe('acquired');
    const keys = turnKeys(req.senderId, req.campaignId);
    expect(await redis.zscore(keys.senderWindow, req.emailId)).toBe(String(T));
    await releaseSendTurn(redis, { ...req, finishedAt: T, keepSeat: false }, config());
    expect(await redis.zscore(keys.senderWindow, req.emailId)).toBeNull();
    expect(await redis.zscore(keys.campaignWindow, req.emailId)).toBeNull();
  });
});

describe('acquireSendTurn (Lua): one at a time, and the real gap', () => {
  it('lets only one email per sender hold the turn', async () => {
    expect((await acquireSendTurn(redis, turn(), config())).kind).toBe('acquired');
    expect(await acquireSendTurn(redis, turn({ now: T + 5_000 }), config())).toMatchObject({
      kind: 'wait',
      reason: 'lock',
    });
  });

  it('measures the gap from when the previous SMTP exchange FINISHED', async () => {
    const req = turn();
    await acquireSendTurn(redis, req, config());
    // That exchange took 3 s.
    await releaseSendTurn(redis, { ...req, finishedAt: T + 3_000, keepSeat: true }, config());

    const next = turn({ now: T + 3_400 });
    expect(await acquireSendTurn(redis, next, config())).toEqual({
      kind: 'wait',
      waitMs: 600,
      reason: 'gap',
    });
    expect((await acquireSendTurn(redis, { ...next, now: T + 4_000 }, config())).kind).toBe(
      'acquired',
    );
  });

  it("frees a dead holder's lock on its own (TTL)", async () => {
    const tiny = config({ lockTtlMs: 200 });
    await acquireSendTurn(redis, turn(), tiny);
    await new Promise((r) => setTimeout(r, 300));
    expect((await acquireSendTurn(redis, turn({ now: T + GAP }), tiny)).kind).toBe('acquired');
  });

  it('only the holder can release the lock', async () => {
    const holder = turn();
    await acquireSendTurn(redis, holder, config());
    await releaseSendTurn(
      redis,
      { ...holder, token: 'someone-else', finishedAt: T, keepSeat: true },
      config(),
    );
    expect(await redis.get(turnKeys(holder.senderId, holder.campaignId).lock)).toBe(holder.token);
  });

  it('under a burst of 40 calls from 4 connections, exactly one wins the turn', async () => {
    const clients = Array.from({ length: 4 }, () => new Redis(env.REDIS_URL));
    try {
      const decisions = await Promise.all(
        Array.from({ length: 40 }, (_, i) =>
          acquireSendTurn(clients[i % 4]!, turn({ plannedAt: T + i }), config()),
        ),
      );
      expect(decisions.filter((d) => d.kind === 'acquired')).toHaveLength(1);
    } finally {
      await Promise.all(clients.map((c) => c.quit()));
    }
  });
});

describe('acquireSendTurn (Lua): order', () => {
  it('serves the earliest-planned waiting email first', async () => {
    const holder = turn({ plannedAt: T });
    await acquireSendTurn(redis, holder, config());

    const early = turn({ plannedAt: T + 100, now: T + 10 });
    const late = turn({ plannedAt: T + 200, now: T + 20 });
    expect((await acquireSendTurn(redis, early, config())).kind).toBe('wait'); // joins the line
    await releaseSendTurn(redis, { ...holder, finishedAt: T, keepSeat: true }, config());

    // The late email asks first once the sender is free, but the early one is still waiting.
    expect(await acquireSendTurn(redis, { ...late, now: T + GAP }, config())).toMatchObject({
      kind: 'wait',
      reason: 'line',
    });
    expect((await acquireSendTurn(redis, { ...early, now: T + GAP }, config())).kind).toBe(
      'acquired',
    );
  });

  it('drops a waiter that stopped polling, so a dead worker cannot block the sender', async () => {
    const ghost = turn({ plannedAt: T, now: T });
    const holder = turn({ plannedAt: T - 1, now: T });
    await acquireSendTurn(redis, holder, config());
    await acquireSendTurn(redis, ghost, config()); // joins the line, then its worker dies
    await releaseSendTurn(redis, { ...holder, finishedAt: T, keepSeat: true }, config());

    const later = turn({ plannedAt: T + 500, now: T + LINE_STALE_MS + 1 });
    expect((await acquireSendTurn(redis, later, config())).kind).toBe('acquired');
  });
});

import type { Redis } from 'ioredis';
import { env } from '../config/env.js';
import { redisKey } from '../lib/redisKeys.js';
import { withScripts } from '../lib/redisScripts.js';

/** A waiter that has not polled for this long loses its place in the sender's line. */
export const LINE_STALE_MS = 5_000;
/** How often a waiter polls while another email of the same sender is ahead or sending. */
export const TURN_POLL_MS = 200;

export interface TurnRequest {
  emailId: string;
  senderId: string;
  campaignId: string;
  /** The planned time (original_scheduled_at). Decides the order inside the sender's line. */
  plannedAt: number;
  /** Unique per attempt. Only the holder can free the lock. */
  token: string;
  /** The compose form's hourly limit. */
  campaignLimit: number;
  now: number;
}

export type TurnDecision =
  /** Send now. `filled` names the limit this send used up for the window ending now, if any. */
  | { kind: 'acquired'; filled: 'sender' | 'campaign' | null }
  /** Try again after `waitMs`: another email is ahead in line, sending, or the gap is not over. */
  | { kind: 'wait'; waitMs: number; reason: 'line' | 'lock' | 'gap' }
  /** A limit is full. A seat at `runAt` is already reserved for this email. */
  | { kind: 'deferred'; runAt: number; limit: 'sender' | 'campaign' }
  /** Nothing free within the lookahead. */
  | { kind: 'full'; limit: 'sender' | 'campaign' };

export interface TurnConfig {
  gapMs: number;
  windowMs: number;
  senderLimit: number;
  horizonMs: number;
  lockTtlMs: number;
}

export const turnConfig = (): TurnConfig => {
  const windowMs = env.RATE_LIMIT_WINDOW_SECONDS * 1000;
  return {
    gapMs: env.MIN_DELAY_BETWEEN_SENDS_MS,
    windowMs,
    senderLimit: env.MAX_EMAILS_PER_HOUR_PER_SENDER,
    horizonMs: env.RATE_LIMIT_MAX_LOOKAHEAD_WINDOWS * windowMs,
    // Long enough for a slow SMTP exchange; short enough that a dead worker frees the sender soon.
    lockTtlMs: 2 * env.SMTP_SOCKET_TIMEOUT_MS + 20_000,
  };
};

/**
 * Per-sender keys share the {s:<id>} hash tag, so on a Redis Cluster they live in one slot. The
 * campaign window is keyed by campaign; see the README ("Redis Cluster") for what that implies.
 */
export const turnKeys = (senderId: string, campaignId: string) => {
  const s = `{s:${senderId}}`;
  return {
    lock: redisKey('turn', s, 'lock'),
    last: redisKey('turn', s, 'last'),
    line: redisKey('turn', s, 'line'),
    seen: redisKey('turn', s, 'seen'),
    senderWindow: redisKey('rl', s, 'win'),
    campaignWindow: redisKey('rl', `{c:${campaignId}}`, 'win'),
  };
};

const asLimit = (value: string): 'sender' | 'campaign' =>
  value === 'campaign' ? 'campaign' : 'sender';

/** One atomic decision (acquireSendTurn.lua). */
export async function acquireSendTurn(
  redis: Redis,
  request: TurnRequest,
  config: TurnConfig = turnConfig(),
): Promise<TurnDecision> {
  const keys = turnKeys(request.senderId, request.campaignId);
  const [code, value, detail] = await withScripts(redis).acquireSendTurn(
    keys.lock,
    keys.last,
    keys.line,
    keys.seen,
    keys.senderWindow,
    keys.campaignWindow,
    request.emailId,
    request.token,
    request.now,
    config.gapMs,
    config.lockTtlMs,
    config.windowMs,
    config.senderLimit,
    request.campaignLimit,
    config.horizonMs,
    request.plannedAt,
    LINE_STALE_MS,
    TURN_POLL_MS,
  );
  switch (code) {
    case 1:
      return { kind: 'acquired', filled: value === 1 ? asLimit(detail) : null };
    case 2:
      return {
        kind: 'wait',
        waitMs: Math.max(1, value),
        reason: detail === 'gap' ? 'gap' : detail === 'lock' ? 'lock' : 'line',
      };
    case 3:
      return { kind: 'deferred', runAt: value, limit: asLimit(detail) };
    default:
      return { kind: 'full', limit: asLimit(detail) };
  }
}

export interface ReleaseRequest {
  emailId: string;
  senderId: string;
  campaignId: string;
  token: string;
  finishedAt: number;
  /** false when the attempt certainly did not reach the server, so it should not use a seat. */
  keepSeat: boolean;
}

/** Ends the turn (releaseSendTurn.lua). Safe to call when the lock has already expired. */
export async function releaseSendTurn(
  redis: Redis,
  request: ReleaseRequest,
  config: TurnConfig = turnConfig(),
): Promise<void> {
  const keys = turnKeys(request.senderId, request.campaignId);
  await withScripts(redis).releaseSendTurn(
    keys.lock,
    keys.last,
    keys.senderWindow,
    keys.campaignWindow,
    request.token,
    request.emailId,
    request.finishedAt,
    config.gapMs,
    request.keepSeat ? 1 : 0,
  );
}

/** A waiter that gives up (moves its job to later) leaves the line, so nobody waits on it. */
export async function leaveSendLine(redis: Redis, senderId: string, emailId: string) {
  const keys = turnKeys(senderId, '');
  await redis.multi().zrem(keys.line, emailId).hdel(keys.seen, emailId).exec();
}

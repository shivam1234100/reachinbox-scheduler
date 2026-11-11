import type { Redis } from 'ioredis';
import { env } from '../config/env.js';
import { redisKey } from '../lib/redisKeys.js';
import { withScripts } from '../lib/redisScripts.js';

export interface SeatRequest {
  senderId: string;
  campaignId: string;
  /** The window to start looking in (normally the current one). */
  startWindow: number;
  /** MAX_EMAILS_PER_HOUR_PER_SENDER */
  senderLimit: number;
  /** The hourly limit chosen on the compose form. */
  campaignLimit: number;
}

export interface Seat {
  window: number;
  /** Seats the sender had already used in that window. Keeps deferred emails in order. */
  seat: number;
  /** This seat used up the sender's or the campaign's limit for that window. */
  filled: boolean;
}

export interface LimiterConfig {
  prefix: string;
  windowSeconds: number;
  maxLookahead: number;
}

export const limiterConfig = (): LimiterConfig => ({
  prefix: redisKey('rl'),
  windowSeconds: env.RATE_LIMIT_WINDOW_SECONDS,
  maxLookahead: env.RATE_LIMIT_MAX_LOOKAHEAD_WINDOWS,
});

/**
 * Reserves one send seat atomically in Redis (spec 8.2). The effective limit is
 * min(sender limit, campaign limit), because a seat needs room under BOTH counters. Returns
 * `null` when nothing is free within the lookahead.
 */
export async function reserveSeat(
  redis: Redis,
  request: SeatRequest,
  config: LimiterConfig = limiterConfig(),
): Promise<Seat | null> {
  const [window, seat, filled] = await withScripts(redis).reserveHourlySlot(
    config.prefix,
    request.senderId,
    request.campaignId,
    request.startWindow,
    request.senderLimit,
    request.campaignLimit,
    config.windowSeconds,
    config.maxLookahead,
  );
  return window < 0 ? null : { window, seat, filled: filled === 1 };
}

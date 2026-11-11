import type { Redis } from 'ioredis';
import { redisKey } from '../lib/redisKeys.js';
import { withScripts } from '../lib/redisScripts.js';

/**
 * Reserves the next free send slot for a sender (spec 8.3), in epoch ms. The caller sleeps until
 * the slot. Every concurrent caller gets a different slot, at least `gapMs` apart.
 */
export function reserveGapSlot(
  redis: Redis,
  senderId: string,
  nowMs: number,
  gapMs: number,
): Promise<number> {
  return withScripts(redis).reserveGapSlot(redisKey('gap', senderId), nowMs, gapMs);
}

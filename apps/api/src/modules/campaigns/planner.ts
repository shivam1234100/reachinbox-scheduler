/**
 * Pure scheduling maths (spec section 7). The hourly limit is deliberately NOT planned here:
 * senders are shared across campaigns, so it is enforced at send time from Redis.
 */

/** The gap between consecutive emails: the campaign's delay, but never below the floor. */
export function effectiveGapMs(delayBetweenSeconds: number, minDelayMs: number): number {
  return Math.max(Math.round(delayBetweenSeconds * 1000), minDelayMs);
}

export interface PlanInput {
  startAt: Date;
  now: Date;
  count: number;
  gapMs: number;
}

/** scheduledAt[i] = start + i × gap. A start in the past is treated as now. */
export function planTimes({ startAt, now, count, gapMs }: PlanInput): Date[] {
  const start = Math.max(startAt.getTime(), now.getTime());
  return Array.from({ length: count }, (_, i) => new Date(start + i * gapMs));
}

/** Sender id for each email: all the same for `single`, round-robin for `rotate`. */
export function assignSenders(
  mode: 'single' | 'rotate',
  senderIds: readonly string[],
  count: number,
): string[] {
  if (senderIds.length === 0) throw new Error('assignSenders needs at least one sender');
  return Array.from({ length: count }, (_, i) =>
    mode === 'single' ? senderIds[0]! : senderIds[i % senderIds.length]!,
  );
}

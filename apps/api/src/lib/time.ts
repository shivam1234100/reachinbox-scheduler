/** Rate-limit windows are fixed epoch windows: window = floor(epochMs / windowMs). */
export const windowOf = (nowMs: number, windowSeconds: number): number =>
  Math.floor(nowMs / (windowSeconds * 1000));

export const windowStartMs = (window: number, windowSeconds: number): number =>
  window * windowSeconds * 1000;

export const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

const UNIT_MS = { ms: 1, s: 1000, m: 60_000, h: 3_600_000 } as const;

/** "30s" → 30000, "5m" → 300000, "1h", "250ms". Used by the load-test script. */
export function parseDuration(text: string): number {
  const match = /^(\d+)(ms|s|m|h)$/.exec(text.trim());
  if (!match) throw new Error(`Cannot read "${text}" as a duration. Use 30s, 5m, 1h or 250ms`);
  return Number(match[1]) * UNIT_MS[match[2] as keyof typeof UNIT_MS];
}

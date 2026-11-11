/** Pure helpers for scripts/load-test.ts, kept here so they can be tested. */

/** Fake recipients: lead+1@example.com ... lead+N@example.com. */
export const fakeRecipients = (count: number): string[] =>
  Array.from({ length: count }, (_, i) => `lead+${i + 1}@example.com`);

export interface ProjectionInput {
  count: number;
  /** The campaign's hourly limit. */
  hourlyLimit: number;
  /** MAX_EMAILS_PER_HOUR_PER_SENDER */
  senderLimit: number;
  senderCount: number;
  startAt: Date;
  windowSeconds: number;
  /** Time between two emails inside a window. */
  gapMs: number;
}

export interface Projection {
  /** Emails that fit in one window: the campaign limit, or all senders' limits, whichever is lower. */
  perWindow: number;
  windows: number;
  /** About when the last email goes out. */
  lastEmailAt: Date;
}

/**
 * What the rate limiter should do with this campaign, worked out up front so a run can be
 * compared with it. A seat is taken when an email is first tried, so the first window offers a
 * full set of seats even when it is partly over.
 */
export function projectSchedule(input: ProjectionInput): Projection {
  const perWindow = Math.max(1, Math.min(input.hourlyLimit, input.senderLimit * input.senderCount));
  const windows = Math.ceil(input.count / perWindow);
  const windowMs = input.windowSeconds * 1000;
  const inLastWindow = input.count - (windows - 1) * perWindow;

  const firstWindowStart = Math.floor(input.startAt.getTime() / windowMs) * windowMs;
  const lastStart =
    windows === 1 ? input.startAt.getTime() : firstWindowStart + (windows - 1) * windowMs;
  return {
    perWindow,
    windows,
    lastEmailAt: new Date(lastStart + (inLastWindow - 1) * input.gapMs),
  };
}

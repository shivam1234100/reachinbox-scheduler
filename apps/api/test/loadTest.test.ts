import { describe, expect, it } from 'vitest';
import { parseDuration, windowOf, windowStartMs } from '../src/lib/time.js';
import { fakeRecipients, projectSchedule } from '../src/modules/campaigns/loadTest.js';

describe('fakeRecipients', () => {
  it('makes N unique lead+N@example.com addresses', () => {
    const list = fakeRecipients(1000);
    expect(list).toHaveLength(1000);
    expect(new Set(list).size).toBe(1000);
    expect(list[0]).toBe('lead+1@example.com');
    expect(list[999]).toBe('lead+1000@example.com');
  });
});

describe('projectSchedule', () => {
  const hour = 3600;
  const tenAm = new Date('2026-11-12T10:00:00.000Z'); // the start of a UTC hour

  it('matches the spec worked example: 1,000 emails, 200 per hour, 2 s gap', () => {
    const p = projectSchedule({
      count: 1000,
      hourlyLimit: 200,
      senderLimit: 200,
      senderCount: 1,
      startAt: tenAm,
      windowSeconds: hour,
      gapMs: 2000,
    });
    expect(p).toMatchObject({ perWindow: 200, windows: 5 });
    // 5th window starts at 14:00, and its 200th email is 199 gaps later: 14:06:38
    expect(p.lastEmailAt.toISOString()).toBe('2026-11-12T14:06:38.000Z');
  });

  it('with 3 senders in rotate mode the campaign limit becomes the binding one', () => {
    const p = projectSchedule({
      count: 1000,
      hourlyLimit: 200,
      senderLimit: 200,
      senderCount: 3,
      startAt: tenAm,
      windowSeconds: hour,
      gapMs: 2000,
    });
    expect(p.perWindow).toBe(200);
  });

  it('with a generous campaign limit the senders together are the limit', () => {
    const p = projectSchedule({
      count: 1000,
      hourlyLimit: 5000,
      senderLimit: 200,
      senderCount: 3,
      startAt: tenAm,
      windowSeconds: hour,
      gapMs: 2000,
    });
    expect(p).toMatchObject({ perWindow: 600, windows: 2 });
  });

  it('a campaign that fits in one window is not delayed at all', () => {
    const p = projectSchedule({
      count: 5,
      hourlyLimit: 200,
      senderLimit: 200,
      senderCount: 1,
      startAt: tenAm,
      windowSeconds: hour,
      gapMs: 2000,
    });
    expect(p).toMatchObject({ perWindow: 200, windows: 1 });
    expect(p.lastEmailAt.getTime()).toBe(tenAm.getTime() + 4 * 2000);
  });

  it('works for the 60 s demo window', () => {
    const start = new Date('2026-11-12T10:00:30.000Z');
    const p = projectSchedule({
      count: 20,
      hourlyLimit: 5,
      senderLimit: 5,
      senderCount: 1,
      startAt: start,
      windowSeconds: 60,
      gapMs: 1000,
    });
    expect(p).toMatchObject({ perWindow: 5, windows: 4 });
    // windows start at 10:00:00, :01:00, :02:00, :03:00, and the last has 5 emails
    expect(p.lastEmailAt.toISOString()).toBe('2026-11-12T10:03:04.000Z');
  });
});

describe('parseDuration', () => {
  it.each([
    ['250ms', 250],
    ['30s', 30_000],
    ['5m', 300_000],
    ['2h', 7_200_000],
    [' 10s ', 10_000],
  ])('%s -> %i ms', (text, ms) => {
    expect(parseDuration(text)).toBe(ms);
  });

  it.each(['', '30', 's', '1.5h', '-5s', '5 min', 'tomorrow'])('rejects "%s"', (text) => {
    expect(() => parseDuration(text)).toThrow(/duration/);
  });
});

describe('windows', () => {
  it('are fixed epoch windows, so one-hour windows line up with UTC hours', () => {
    const ten = Date.parse('2026-11-12T10:00:00.000Z');
    expect(windowOf(ten, 3600)).toBe(windowOf(ten + 3_599_999, 3600));
    expect(windowOf(ten + 3_600_000, 3600)).toBe(windowOf(ten, 3600) + 1);
    expect(windowStartMs(windowOf(ten + 1234, 3600), 3600)).toBe(ten);
  });
});

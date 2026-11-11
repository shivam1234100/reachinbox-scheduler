import { describe, expect, it } from 'vitest';
import { assignSenders, effectiveGapMs, planTimes } from '../src/modules/campaigns/planner.js';

describe('effectiveGapMs', () => {
  it('uses the campaign delay when it is above the floor', () => {
    expect(effectiveGapMs(5, 2000)).toBe(5000);
  });

  it('never goes below the minimum delay between sends', () => {
    expect(effectiveGapMs(0, 2000)).toBe(2000);
    expect(effectiveGapMs(1, 2000)).toBe(2000);
    expect(effectiveGapMs(2, 2000)).toBe(2000);
  });

  it('handles fractional seconds', () => {
    expect(effectiveGapMs(2.5, 2000)).toBe(2500);
  });

  it('allows a zero floor', () => {
    expect(effectiveGapMs(0, 0)).toBe(0);
  });
});

describe('planTimes', () => {
  const now = new Date('2026-11-12T10:00:00.000Z');

  it('spaces emails by the gap starting at startAt: start + i × gap', () => {
    const startAt = new Date('2026-11-12T10:30:00.000Z');
    const times = planTimes({ startAt, now, count: 4, gapMs: 2000 });
    expect(times.map((t) => t.toISOString())).toEqual([
      '2026-11-12T10:30:00.000Z',
      '2026-11-12T10:30:02.000Z',
      '2026-11-12T10:30:04.000Z',
      '2026-11-12T10:30:06.000Z',
    ]);
  });

  it('treats a start time in the past as now', () => {
    const times = planTimes({
      startAt: new Date('2020-01-01T00:00:00Z'),
      now,
      count: 2,
      gapMs: 1000,
    });
    expect(times[0]!.getTime()).toBe(now.getTime());
    expect(times[1]!.getTime()).toBe(now.getTime() + 1000);
  });

  it('matches the worked example: 1,000 emails at a 2 s gap end 1,998 s after the start', () => {
    const startAt = new Date('2026-11-12T10:00:00.000Z');
    const times = planTimes({ startAt, now, count: 1000, gapMs: 2000 });
    expect(times).toHaveLength(1000);
    expect(times[999]!.getTime() - times[0]!.getTime()).toBe(999 * 2000);
  });

  it('is strictly increasing when the gap is positive', () => {
    const times = planTimes({ startAt: now, now, count: 50, gapMs: 1 });
    for (let i = 1; i < times.length; i += 1) {
      expect(times[i]!.getTime()).toBeGreaterThan(times[i - 1]!.getTime());
    }
  });

  it('returns nothing for a count of zero', () => {
    expect(planTimes({ startAt: now, now, count: 0, gapMs: 1000 })).toEqual([]);
  });
});

describe('assignSenders', () => {
  it('single: every email uses the one sender', () => {
    expect(assignSenders('single', ['s1'], 3)).toEqual(['s1', 's1', 's1']);
  });

  it('rotate: email i uses senders[i % n]', () => {
    expect(assignSenders('rotate', ['a', 'b', 'c'], 7)).toEqual([
      'a',
      'b',
      'c',
      'a',
      'b',
      'c',
      'a',
    ]);
  });

  it('rotate with one sender behaves like single', () => {
    expect(assignSenders('rotate', ['a'], 3)).toEqual(['a', 'a', 'a']);
  });

  it('refuses to assign without a sender', () => {
    expect(() => assignSenders('rotate', [], 3)).toThrow();
  });
});

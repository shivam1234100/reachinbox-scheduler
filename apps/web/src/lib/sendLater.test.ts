import { describe, expect, it } from 'vitest';
import { formatSendLater } from './format';
import { fromLocalInputValue, sendLaterPresets, toLocalInputValue, tomorrowAt } from './sendLater';

const now = new Date(2026, 10, 11, 14, 37, 52); // Wed 11 Nov 2026, 2:37:52 PM local

describe('send later presets', () => {
  it('offers the four choices from the design', () => {
    expect(sendLaterPresets(now).map((p) => p.label)).toEqual([
      'Tomorrow',
      'Tomorrow, 10:00 AM',
      'Tomorrow, 11:00 AM',
      'Tomorrow, 3:00 PM',
    ]);
  });

  it('"Tomorrow" is the same time of day, without seconds', () => {
    expect(tomorrowAt(now)).toEqual(new Date(2026, 10, 12, 14, 37, 0, 0));
  });

  it('puts the timed presets on the next day at that time', () => {
    const [, ten, eleven, three] = sendLaterPresets(now);
    expect(ten!.date).toEqual(new Date(2026, 10, 12, 10, 0));
    expect(eleven!.date).toEqual(new Date(2026, 10, 12, 11, 0));
    expect(three!.date).toEqual(new Date(2026, 10, 12, 15, 0));
  });

  it('rolls over the end of a month and a year', () => {
    expect(tomorrowAt(new Date(2026, 11, 31, 9, 0), 10)).toEqual(new Date(2027, 0, 1, 10, 0));
  });
});

describe('datetime-local helpers', () => {
  it('round trips, with the minute precision the input has', () => {
    const date = new Date(2026, 10, 12, 9, 5);
    expect(toLocalInputValue(date)).toBe('2026-11-12T09:05');
    expect(fromLocalInputValue('2026-11-12T09:05')).toEqual(date);
  });

  it('gives null for an empty or broken value', () => {
    expect(fromLocalInputValue('')).toBeNull();
    expect(fromLocalInputValue('not a date')).toBeNull();
  });
});

describe('formatSendLater', () => {
  it('says Today, Tomorrow, or the date', () => {
    expect(formatSendLater(new Date(2026, 10, 11, 18, 0), now)).toBe('Today, 6:00 PM');
    expect(formatSendLater(new Date(2026, 10, 12, 10, 0), now)).toBe('Tomorrow, 10:00 AM');
    expect(formatSendLater(new Date(2026, 10, 20, 10, 0), now)).toBe('Fri 20 Nov, 10:00 AM');
  });
});

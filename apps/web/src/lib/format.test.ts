import { describe, expect, it } from 'vitest';
import {
  formatClock,
  formatCount,
  formatDetailDate,
  formatListTime,
  formatTimelineTime,
} from './format';

const now = new Date(2026, 10, 11, 12, 0, 0); // Wed 11 Nov 2026, local

describe('formatListTime', () => {
  it('is the weekday and time with seconds, as in the design, in the viewer timezone', () => {
    expect(formatListTime(new Date(2026, 10, 12, 9, 15, 12).toISOString(), now)).toBe(
      'Thu 9:15:12 AM',
    );
    expect(formatListTime(new Date(2026, 10, 9, 20, 15, 12).toISOString(), now)).toBe(
      'Mon 8:15:12 PM',
    );
  });

  it('adds the date when a bare weekday would be ambiguous', () => {
    expect(formatListTime(new Date(2026, 10, 25, 9, 0, 0).toISOString(), now)).toBe(
      '25 Nov, 9:00:00 AM',
    );
    expect(formatListTime(new Date(2027, 0, 5, 9, 0, 0).toISOString(), now)).toBe(
      '5 Jan 2027, 9:00:00 AM',
    );
  });

  it('gives an empty string for a bad date instead of throwing', () => {
    expect(formatListTime('garbage', now)).toBe('');
  });
});

describe('the other formats', () => {
  const iso = new Date(2026, 10, 3, 10, 23, 5).toISOString();
  it('formats the detail date, a clock time and a timeline time', () => {
    expect(formatDetailDate(iso)).toBe('Nov 3, 10:23 AM');
    expect(formatClock(iso)).toBe('10:23 AM');
    expect(formatTimelineTime(iso)).toBe('Nov 3, 10:23:05 AM');
  });
  it('formats counts with thousands separators', () => {
    expect(formatCount(785)).toBe('785');
    expect(formatCount(12345)).toBe('12,345');
  });
});

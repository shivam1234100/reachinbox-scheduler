import { describe, expect, it } from 'vitest';
import { DUPLICATE_SIGNAL_WINDOW_MS, isDuplicateSignal } from '../src/lib/shutdown.js';

describe('isDuplicateSignal', () => {
  const first = 1_000_000;

  it('treats a signal arriving at once as the same Ctrl+C (it comes by two routes)', () => {
    expect(isDuplicateSignal(first, first)).toBe(true);
    expect(isDuplicateSignal(first, first + 50)).toBe(true);
    expect(isDuplicateSignal(first, first + DUPLICATE_SIGNAL_WINDOW_MS - 1)).toBe(true);
  });

  it('treats a later signal as a deliberate second press that forces exit', () => {
    expect(isDuplicateSignal(first, first + DUPLICATE_SIGNAL_WINDOW_MS)).toBe(false);
    expect(isDuplicateSignal(first, first + 5_000)).toBe(false);
  });
});

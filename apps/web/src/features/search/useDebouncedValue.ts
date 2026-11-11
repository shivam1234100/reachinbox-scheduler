import { useEffect, useState } from 'react';

/**
 * Follows `value`, but only after it has stopped changing for `delayMs`. This is a one-shot timer
 * that restarts on every keystroke, not polling.
 */
export function useDebouncedValue<T>(value: T, delayMs: number): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = window.setTimeout(() => setDebounced(value), delayMs);
    return () => window.clearTimeout(timer);
  }, [value, delayMs]);
  return debounced;
}

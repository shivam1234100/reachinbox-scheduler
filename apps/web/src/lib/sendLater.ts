/** A time-of-day on the day after `from`, in the viewer's timezone. Seconds are zeroed. */
export function tomorrowAt(from: Date, hours?: number, minutes = 0): Date {
  const date = new Date(from);
  date.setDate(date.getDate() + 1);
  if (hours === undefined) {
    // "Tomorrow" with no time means the same time of day as now.
    date.setSeconds(0, 0);
  } else {
    date.setHours(hours, minutes, 0, 0);
  }
  return date;
}

export interface SendLaterPreset {
  label: string;
  date: Date;
}

/** The quick choices in the Send Later popover (spec section 16.4 and the Figma). */
export function sendLaterPresets(now: Date = new Date()): SendLaterPreset[] {
  return [
    { label: 'Tomorrow', date: tomorrowAt(now) },
    { label: 'Tomorrow, 10:00 AM', date: tomorrowAt(now, 10) },
    { label: 'Tomorrow, 11:00 AM', date: tomorrowAt(now, 11) },
    { label: 'Tomorrow, 3:00 PM', date: tomorrowAt(now, 15) },
  ];
}

const pad = (value: number) => String(value).padStart(2, '0');

/** The value format `<input type="datetime-local">` uses, in local time. */
export function toLocalInputValue(date: Date): string {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** Reads a `datetime-local` value back into a Date, or null when it is empty or invalid. */
export function fromLocalInputValue(value: string): Date | null {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

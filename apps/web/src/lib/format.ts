import { format, differenceInCalendarDays } from 'date-fns';

/**
 * The time shown on a list row, in the viewer's own timezone. Close to now it is the weekday and
 * time with seconds, as in the design ("Tue 9:15:12 AM"). Further away the date is added, because
 * a weekday alone would be ambiguous.
 */
export function formatListTime(iso: string, now: Date = new Date()): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  if (Math.abs(differenceInCalendarDays(date, now)) <= 6) return format(date, 'EEE h:mm:ss a');
  const sameYear = date.getFullYear() === now.getFullYear();
  return format(date, sameYear ? 'd MMM, h:mm:ss a' : 'd MMM yyyy, h:mm:ss a');
}

/** "Nov 3, 10:23 AM", the date line of the email detail. */
export function formatDetailDate(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? '' : format(date, 'MMM d, h:mm a');
}

/** "10:06 AM", for short sentences such as the deferral tooltip. */
export function formatClock(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? '' : format(date, 'h:mm a');
}

/** "Tomorrow, 10:00 AM" style label for the Send Later popover. */
export function formatSendLater(date: Date, now: Date = new Date()): string {
  const days = differenceInCalendarDays(date, now);
  const time = format(date, 'h:mm a');
  if (days === 0) return `Today, ${time}`;
  if (days === 1) return `Tomorrow, ${time}`;
  return `${format(date, 'EEE d MMM')}, ${time}`;
}

/** "1,234" */
export const formatCount = (value: number): string => value.toLocaleString('en-US');

/** "Nov 3, 10:23:05 AM", for the steps in an email's timeline. */
export function formatTimelineTime(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? '' : format(date, 'MMM d, h:mm:ss a');
}

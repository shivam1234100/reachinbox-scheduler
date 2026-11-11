import { cn } from '../../lib/cn';

/** A grey placeholder bar that pulses while data loads. */
export function Skeleton({ className }: { className?: string }) {
  return (
    <span aria-hidden className={cn('block animate-pulse rounded-md bg-divider', className)} />
  );
}

import type { EmailStatus } from '@reachinbox/shared';
import { CalendarClock, CircleAlert, CircleHelp, Clock, Loader } from 'lucide-react';
import { cn } from '../../lib/cn';

const styles: Record<EmailStatus, string> = {
  scheduled: 'border-wait-border bg-wait-bg text-wait-text',
  deferred: 'border-wait-border bg-wait-bg text-wait-text',
  sending: 'border-primary bg-primary-tint text-primary-dark',
  sent: 'border-done-border bg-done-bg text-done-text',
  failed: 'border-fail-border bg-fail-bg text-fail-text',
  uncertain: 'border-fail-border bg-fail-bg text-fail-text',
};

const LABELS: Record<EmailStatus, string> = {
  scheduled: 'Scheduled',
  deferred: 'Deferred',
  sending: 'Sending',
  sent: 'Sent',
  failed: 'Failed',
  uncertain: 'Unconfirmed',
};

interface StatusBadgeProps {
  status: EmailStatus;
  /** Shown instead of the word for waiting emails, as in the design ("Tue 9:15:12 AM"). */
  time?: string;
  /** Explains the status on hover (the deferral reason, or the SMTP error). */
  title?: string;
  className?: string;
}

/** The status pill from the design. Waiting emails show their time next to a clock. */
export function StatusBadge({ status, time, title, className }: StatusBadgeProps) {
  const waiting = status === 'scheduled' || status === 'deferred';
  return (
    <span
      title={title}
      data-status={status}
      className={cn(
        'inline-flex h-[22px] shrink-0 items-center gap-1 rounded-full border px-2 text-xs font-normal whitespace-nowrap',
        styles[status],
        className,
      )}
    >
      {status === 'scheduled' && <Clock className="size-3" aria-hidden />}
      {status === 'deferred' && <CalendarClock className="size-3" aria-hidden />}
      {status === 'sending' && <Loader className="size-3 animate-spin" aria-hidden />}
      {status === 'failed' && <CircleAlert className="size-3" aria-hidden />}
      {status === 'uncertain' && <CircleHelp className="size-3" aria-hidden />}
      {waiting && time ? (
        <>
          <span className="sr-only">{LABELS[status]}: </span>
          {time}
        </>
      ) : (
        LABELS[status]
      )}
    </span>
  );
}

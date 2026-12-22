import type { EmailDetail as EmailDetailData, TimelineEvent } from '@reachinbox/shared';
import { Check, ExternalLink, X } from 'lucide-react';
import { StatusBadge } from '../../components/ui/StatusBadge';
import { buttonStyles } from '../../components/ui/Button';
import { formatDetailDate, formatTimelineTime } from '../../lib/format';
import { statusTitle } from './EmailRowItem';

function describe(event: TimelineEvent): string {
  const at = formatTimelineTime(event.at);
  switch (event.kind) {
    case 'scheduled':
      return `Scheduled for ${at}`;
    case 'deferred':
      return `Hourly limit reached: moved from ${formatTimelineTime(event.from ?? event.at)} to ${at}`;
    case 'sending':
      return `Sending started ${at}`;
    case 'sent':
      return `Sent ${at}`;
    case 'failed':
      return `Failed ${at}${event.detail ? `: ${event.detail}` : ''}`;
    case 'uncertain':
      return `Delivery unconfirmed ${at}${event.detail ? `: ${event.detail}` : ''}`;
  }
}

/** The message as the design shows it, then its delivery status underneath. */
export function EmailDetail({ email }: { email: EmailDetailData }) {
  const when = email.sentAt ?? email.scheduledAt;
  return (
    <article className="mx-auto w-full max-w-[1088px] px-6 pt-8 pb-20">
      <div className="flex gap-4">
        <span
          aria-hidden
          className="flex size-10 shrink-0 items-center justify-center rounded-full bg-avatar text-lg text-white"
        >
          {(email.senderLabel || email.senderEmail).charAt(0).toUpperCase()}
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex items-start justify-between gap-4">
            <p className="min-w-0 truncate">
              <span className="font-semibold text-ink">{email.senderLabel}</span>{' '}
              <span className="text-sm text-muted">&lt;{email.senderEmail}&gt;</span>
            </p>
            <time dateTime={when} className="shrink-0 text-xs text-muted">
              {formatDetailDate(when)}
            </time>
          </div>
          <p className="mt-0.5 text-xs text-muted">to {email.recipient}</p>

          <div className="mt-7 text-base leading-relaxed break-words whitespace-pre-wrap text-ink-body">
            {email.body}
          </div>

          <section
            aria-labelledby="delivery-heading"
            className="mt-12 rounded-xl border border-line p-5"
          >
            <div className="flex flex-wrap items-center gap-3">
              <h2 id="delivery-heading" className="text-sm font-semibold text-ink">
                Delivery
              </h2>
              <StatusBadge status={email.status} title={statusTitle(email)} />
              <span className="text-xs text-muted">
                {email.attempts} {email.attempts === 1 ? 'attempt' : 'attempts'}
              </span>
              {email.previewUrl && (
                <a
                  href={email.previewUrl}
                  target="_blank"
                  rel="noreferrer"
                  className={buttonStyles({ variant: 'outline', size: 'sm', className: 'ml-auto' })}
                >
                  <ExternalLink className="size-3.5" aria-hidden />
                  Open Ethereal preview
                </a>
              )}
            </div>

            <ol className="mt-4 flex flex-col gap-2.5 text-sm text-ink-soft">
              {email.timeline.map((event, index) => (
                <li key={`${event.kind}-${index}`} className="flex items-start gap-2.5">
                  <span
                    aria-hidden
                    className={
                      event.kind === 'failed' || event.kind === 'uncertain'
                        ? 'mt-0.5 flex size-4 items-center justify-center rounded-full bg-fail-bg text-fail-text'
                        : 'mt-0.5 flex size-4 items-center justify-center rounded-full bg-primary-tint text-primary'
                    }
                  >
                    {event.kind === 'failed' || event.kind === 'uncertain' ? (
                      <X className="size-3" />
                    ) : (
                      <Check className="size-3" />
                    )}
                  </span>
                  {describe(event)}
                </li>
              ))}
            </ol>

            {email.lastError && email.status !== 'failed' && email.status !== 'uncertain' && (
              <p className="mt-4 rounded-lg bg-wait-bg px-3 py-2 text-xs text-wait-text">
                Last attempt failed and will be retried: {email.lastError}
              </p>
            )}
          </section>
        </div>
      </div>
    </article>
  );
}

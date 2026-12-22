import type { SearchHit } from '@reachinbox/shared';
import { ExternalLink } from 'lucide-react';
import { Link } from 'react-router';
import { HighlightedText } from '../../components/ui/HighlightedText';
import { StatusBadge } from '../../components/ui/StatusBadge';
import { formatClock, formatListTime } from '../../lib/format';
import type { ListRow } from './queries';

/** The words that explain a status when you hover its pill. */
export function statusTitle(row: ListRow): string | undefined {
  if (row.status === 'deferred') {
    return `Hourly limit reached, moved from ${formatClock(row.originalScheduledAt)} to ${formatClock(row.scheduledAt)}`;
  }
  if (row.status === 'failed') return row.lastError ?? 'Sending failed';
  if (row.status === 'uncertain') {
    return row.lastError ?? 'Delivery could not be confirmed. It was not sent again automatically.';
  }
  if (row.status === 'sending') return 'Being sent right now';
  return undefined;
}

/** What a row shows next to the pill: the planned time while waiting, nothing once sent. */
function pillTime(row: ListRow): string | undefined {
  return row.status === 'scheduled' || row.status === 'deferred'
    ? formatListTime(row.scheduledAt)
    : undefined;
}

/** When a finished email went out (or failed), shown at the right edge. */
const finishedAt = (row: ListRow) =>
  row.status === 'sent' || row.status === 'failed' || row.status === 'uncertain'
    ? formatListTime(row.sentAt ?? row.updatedAt)
    : null;

export function EmailRowItem({ row }: { row: ListRow | SearchHit }) {
  const highlights = 'highlights' in row ? row.highlights : undefined;
  const finished = finishedAt(row);

  return (
    <li className="relative flex h-14 items-center border-b border-divider pr-4 pl-6 text-sm hover:bg-field/60">
      {/* A link stretched over the whole row, so the row opens the email but the preview link still works. */}
      <Link
        to={`/emails/${row.id}`}
        className="absolute inset-0 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary"
        aria-label={`Open email to ${row.recipient}: ${row.subject}`}
      />
      <span title={row.recipient} className="w-[209px] shrink-0 truncate pr-4 text-ink">
        To: <HighlightedText highlight={highlights?.recipient} fallback={row.recipient} />
      </span>
      <StatusBadge
        status={row.status}
        time={pillTime(row)}
        title={statusTitle(row)}
        className="mr-1.5 shrink-0"
      />
      <span className="min-w-0 flex-1 truncate">
        <span className="font-medium text-ink">
          <HighlightedText highlight={highlights?.subject} fallback={row.subject} />
        </span>
        {(highlights?.body ?? row.bodyPreview) && (
          <span className="text-faint">
            {' - '}
            <HighlightedText highlight={highlights?.body} fallback={row.bodyPreview} />
          </span>
        )}
      </span>
      {finished && (
        <span className="ml-4 shrink-0 text-xs whitespace-nowrap text-muted">{finished}</span>
      )}
      {row.status === 'sent' && row.previewUrl && (
        <a
          href={row.previewUrl}
          target="_blank"
          rel="noreferrer"
          title="Open the Ethereal preview"
          aria-label={`Open the Ethereal preview of the email to ${row.recipient}`}
          className="relative ml-3 shrink-0 rounded p-1 text-icon hover:text-primary"
        >
          <ExternalLink className="size-4" aria-hidden />
        </a>
      )}
    </li>
  );
}

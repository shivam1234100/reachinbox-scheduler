import { Inbox, SearchX } from 'lucide-react';
import { Link } from 'react-router';
import { buttonStyles } from '../../components/ui/Button';
import { EmptyState } from '../../components/ui/EmptyState';
import { ErrorState } from '../../components/ui/ErrorState';
import { Skeleton } from '../../components/ui/Skeleton';
import { Button } from '../../components/ui/Button';
import { EmailRowItem } from './EmailRowItem';
import type { ListRow } from './queries';

interface EmailTableProps {
  rows: ListRow[] | undefined;
  isLoading: boolean;
  error: Error | null;
  onRetry: () => void;
  hasNextPage: boolean;
  isFetchingNextPage: boolean;
  onLoadMore: () => void;
  /** The empty-state wording for this list ("No scheduled emails yet"). */
  emptyTitle: string;
  /** Set when the rows are search results, so "no matches" is not mistaken for "no emails". */
  searchTerm?: string;
}

function SkeletonRows() {
  return (
    <ul aria-busy="true" aria-label="Loading emails">
      {Array.from({ length: 6 }, (_, index) => (
        <li key={index} className="flex h-14 items-center border-b border-divider pr-4 pl-6">
          <Skeleton className="h-4 w-40" />
          <Skeleton className="mr-3 ml-[72px] h-[22px] w-28 rounded-full" />
          <Skeleton className="h-4 w-2/5" />
        </li>
      ))}
    </ul>
  );
}

/** The one list used by the Scheduled tab, the Sent tab and search: loading, empty, error, rows. */
export function EmailTable({
  rows,
  isLoading,
  error,
  onRetry,
  hasNextPage,
  isFetchingNextPage,
  onLoadMore,
  emptyTitle,
  searchTerm,
}: EmailTableProps) {
  if (isLoading) return <SkeletonRows />;
  // A failed refresh keeps showing the rows we already have. Only an empty failure is an error page.
  if (error && !rows?.length) {
    return <ErrorState message={error.message} onRetry={onRetry} />;
  }
  if (!rows?.length) {
    return searchTerm ? (
      <EmptyState
        icon={<SearchX className="size-6" aria-hidden />}
        title={`No emails match "${searchTerm}"`}
        description="Try a different word or part of an address."
      />
    ) : (
      <EmptyState
        icon={<Inbox className="size-6" aria-hidden />}
        title={emptyTitle}
        description="Compose a campaign and it will show up here."
        action={
          <Link to="/compose" className={buttonStyles({ variant: 'outline' })}>
            Compose
          </Link>
        }
      />
    );
  }

  return (
    <>
      <ul>
        {rows.map((row) => (
          <EmailRowItem key={row.id} row={row} />
        ))}
      </ul>
      {hasNextPage && (
        <div className="flex justify-center py-6">
          <Button variant="secondary" loading={isFetchingNextPage} onClick={onLoadMore}>
            Load more
          </Button>
        </div>
      )}
    </>
  );
}

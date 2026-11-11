import type { Tab } from '@reachinbox/shared';
import { useIsFetching, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { EmailTable } from '../features/emails/EmailTable';
import { emailKeys, useEmails } from '../features/emails/queries';
import { useEmailSearch } from '../features/search/useEmailSearch';
import { SearchBar } from '../features/search/SearchBar';
import { useDebouncedValue } from '../features/search/useDebouncedValue';

/** Spec section 13: the search bar waits 300 ms after the last keystroke. */
const SEARCH_DEBOUNCE_MS = 300;

const COPY: Record<Tab, { title: string; empty: string }> = {
  scheduled: { title: 'Scheduled emails', empty: 'No scheduled emails yet' },
  sent: { title: 'Sent emails', empty: 'No sent emails yet' },
};

/**
 * The list of one tab, with the search bar above it. A non-empty search switches the list to the
 * Elasticsearch endpoint, still limited to this tab.
 */
export function EmailListPage({ tab }: { tab: Tab }) {
  const [text, setText] = useState('');
  const term = useDebouncedValue(text.trim(), SEARCH_DEBOUNCE_MS);
  const searching = term.length > 0;

  const list = useEmails(tab, !searching);
  const search = useEmailSearch(tab, term);
  const active = searching ? search : list;

  const queryClient = useQueryClient();
  const fetching = useIsFetching({ queryKey: emailKeys.all }) > 0;

  const rows = searching ? search.data?.rows : list.data;
  return (
    <section aria-labelledby="list-title">
      <h1 id="list-title" className="sr-only">
        {COPY[tab].title}
      </h1>
      <SearchBar
        value={text}
        onChange={setText}
        onRefresh={() => void queryClient.invalidateQueries({ queryKey: emailKeys.all })}
        refreshing={fetching}
      />
      <EmailTable
        rows={rows}
        // While the first page of a NEW search loads, show the skeleton rather than a stale list.
        isLoading={active.isPending && (searching ? search.fetchStatus !== 'idle' : true)}
        error={active.error}
        onRetry={() => void active.refetch()}
        hasNextPage={active.hasNextPage}
        isFetchingNextPage={active.isFetchingNextPage}
        onLoadMore={() => void active.fetchNextPage()}
        emptyTitle={COPY[tab].empty}
        searchTerm={searching ? term : undefined}
      />
    </section>
  );
}

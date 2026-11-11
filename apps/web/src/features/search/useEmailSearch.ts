import type { Tab } from '@reachinbox/shared';
import { keepPreviousData, useInfiniteQuery } from '@tanstack/react-query';
import { api } from '../../api/endpoints';
import { emailKeys, refetchWhileVisible, uniqueRows } from '../emails/queries';

/** Search results (Elasticsearch), paged by page number. */
export function useEmailSearch(tab: Tab, q: string) {
  return useInfiniteQuery({
    queryKey: [...emailKeys.all, 'search', tab, q] as const,
    queryFn: ({ pageParam }) => api.searchEmails({ q, tab, page: pageParam }),
    initialPageParam: 1,
    getNextPageParam: (last) => (last.page < last.totalPages ? last.page + 1 : undefined),
    enabled: q.length > 0,
    refetchInterval: refetchWhileVisible,
    // Keep the old results on screen while the next query loads, so typing does not flash.
    placeholderData: keepPreviousData,
    select: (data) => ({
      rows: uniqueRows(data.pages),
      total: data.pages[0]?.total ?? 0,
    }),
  });
}

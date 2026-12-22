import type { EmailRow, SearchHighlights, Tab } from '@reachinbox/shared';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { api } from '../../api/endpoints';

/** Statuses change on screen while the demo runs (spec section 16.3), but only for a visible tab. */
export const LIVE_REFRESH_MS = 5_000;

export const refetchWhileVisible = () =>
  document.visibilityState === 'visible' ? LIVE_REFRESH_MS : false;

/** One prefix for every email query, so a single invalidation refreshes lists, counts and search. */
export const emailKeys = {
  all: ['emails'] as const,
  list: (tab: Tab) => ['emails', 'list', tab] as const,
  counts: ['emails', 'counts'] as const,
  detail: (id: string) => ['emails', 'detail', id] as const,
};

/** Rows from every loaded page, without repeats (a refetch can see a row on two pages). */
export function uniqueRows<T extends { id: string }>(pages: ReadonlyArray<{ items: T[] }>): T[] {
  const seen = new Set<string>();
  const rows: T[] = [];
  for (const page of pages) {
    for (const row of page.items) {
      if (!seen.has(row.id)) {
        seen.add(row.id);
        rows.push(row);
      }
    }
  }
  return rows;
}

/** The Scheduled or Sent list, loaded page by page with the API's keyset cursor. */
export function useEmails(tab: Tab, enabled = true) {
  return useInfiniteQuery({
    queryKey: emailKeys.list(tab),
    queryFn: ({ pageParam }) => api.listEmails({ tab, cursor: pageParam }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    refetchInterval: refetchWhileVisible,
    enabled,
    select: (data) => uniqueRows(data.pages),
  });
}

/**
 * Counts for the sidebar badges. The Sent badge adds failed and unconfirmed emails, because the
 * Sent tab lists them.
 */
export function useEmailCounts() {
  return useQuery({
    queryKey: emailKeys.counts,
    queryFn: api.emailCounts,
    refetchInterval: refetchWhileVisible,
    select: (counts) => ({
      scheduled: counts.scheduled,
      sent: counts.sent + counts.failed + counts.uncertain,
    }),
  });
}

export function useEmail(id: string) {
  return useQuery({ queryKey: emailKeys.detail(id), queryFn: () => api.emailDetail(id) });
}

export type ListRow = EmailRow & { highlights?: SearchHighlights };

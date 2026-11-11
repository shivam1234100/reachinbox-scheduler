import type { MeResponse } from '@reachinbox/shared';
import { useQuery } from '@tanstack/react-query';
import { fetchMe, meQueryKey } from './meQuery';

const FIVE_MINUTES_MS = 5 * 60 * 1000;

/** The signed-in user, `null` when signed out. */
export function useMe() {
  return useQuery({ queryKey: meQueryKey, queryFn: fetchMe, staleTime: FIVE_MINUTES_MS });
}

/** For components rendered inside <RequireAuth>, where the user is guaranteed to exist. */
export function useCurrentUser(): MeResponse {
  const { data } = useMe();
  if (!data) throw new Error('useCurrentUser must be used inside <RequireAuth>');
  return data;
}

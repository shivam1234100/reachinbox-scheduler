import { MutationCache, QueryCache, QueryClient } from '@tanstack/react-query';
import { isUnauthorized } from '../api/client';
import { meQueryKey } from '../features/auth/meQuery';

/**
 * "A 401 anywhere redirects to /login": any query or mutation that fails with 401 marks the
 * user as signed out, and RequireAuth then redirects.
 */
export function createQueryClient(): QueryClient {
  const onError = (error: unknown): void => {
    if (isUnauthorized(error)) client.setQueryData(meQueryKey, null);
  };
  const client: QueryClient = new QueryClient({
    queryCache: new QueryCache({ onError }),
    mutationCache: new MutationCache({ onError }),
    defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } },
  });
  return client;
}

export const queryClient = createQueryClient();

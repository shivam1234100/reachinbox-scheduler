import type { MeResponse } from '@reachinbox/shared';
import { api } from '../../api/endpoints';
import { isUnauthorized } from '../../api/client';

export const meQueryKey = ['me'] as const;

/** Being signed out is a normal state, not an error, so a 401 resolves to null. */
export async function fetchMe(): Promise<MeResponse | null> {
  try {
    return await api.me();
  } catch (err) {
    if (isUnauthorized(err)) return null;
    throw err;
  }
}

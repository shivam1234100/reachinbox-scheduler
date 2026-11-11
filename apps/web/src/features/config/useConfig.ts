import { useQuery } from '@tanstack/react-query';
import { api } from '../../api/endpoints';

const TEN_MINUTES_MS = 10 * 60 * 1000;

/** The server's limits (max per hour, minimum delay, max recipients). They rarely change. */
export function useConfig() {
  return useQuery({ queryKey: ['config'], queryFn: api.config, staleTime: TEN_MINUTES_MS });
}

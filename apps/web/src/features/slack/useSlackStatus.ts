import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { ApiRequestError } from '../../api/client';
import { api } from '../../api/endpoints';

export const slackQueryKey = ['slack'] as const;

const THIRTY_SECONDS_MS = 30 * 1000;

export function useSlackStatus() {
  return useQuery({
    queryKey: slackQueryKey,
    queryFn: api.slackStatus,
    staleTime: THIRTY_SECONDS_MS,
  });
}

const messageOf = (error: unknown, fallback: string): string =>
  error instanceof ApiRequestError ? error.message : fallback;

/** POST /integrations/slack/test: sends a real message to the connected channel. */
export function useSlackTest() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: api.slackTest,
    onSuccess: () => toast.success('Test message sent. Check your Slack channel.'),
    onError: (error) => {
      toast.error(messageOf(error, 'Could not send the test message.'));
      // The webhook may have been revoked, so the connected state can have changed.
      void queryClient.invalidateQueries({ queryKey: slackQueryKey });
    },
  });
}

export function useSlackDisconnect() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: api.slackDisconnect,
    onSuccess: async () => {
      toast.success('Slack disconnected. Alerts are off until you connect again.');
      await queryClient.invalidateQueries({ queryKey: slackQueryKey });
    },
    onError: (error) => toast.error(messageOf(error, 'Could not disconnect Slack.')),
  });
}

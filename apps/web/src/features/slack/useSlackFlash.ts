import { slackFlashSchema, type SlackFlash } from '@reachinbox/shared';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';
import { useSearchParams } from 'react-router';
import { toast } from 'sonner';
import { slackQueryKey } from './useSlackStatus';

export const SLACK_FLASH_MESSAGES: Record<
  SlackFlash,
  { kind: 'success' | 'info' | 'error'; text: string }
> = {
  connected: {
    kind: 'success',
    text: 'Slack connected. A confirmation was posted to your channel.',
  },
  denied: { kind: 'info', text: 'Slack connection was cancelled.' },
  error: { kind: 'error', text: 'Could not connect Slack. Please try again.' },
};

/**
 * Slack sends the browser back as ?slack=connected|denied|error. Show it once as a toast, refresh
 * the connection status, and tidy the URL.
 */
export function useSlackFlash(): void {
  const [params, setParams] = useSearchParams();
  const queryClient = useQueryClient();
  const parsed = slackFlashSchema.safeParse(params.get('slack'));
  const flash = parsed.success ? parsed.data : null;

  useEffect(() => {
    if (!flash) return;
    const { kind, text } = SLACK_FLASH_MESSAGES[flash];
    toast[kind](text, { id: 'slack-flash' });
    void queryClient.invalidateQueries({ queryKey: slackQueryKey });
    const next = new URLSearchParams(params);
    next.delete('slack');
    setParams(next, { replace: true });
  }, [flash, params, queryClient, setParams]);
}

import type { MeResponse, SlackStatus } from '@reachinbox/shared';
import { apiFetch } from './client';

/** A plain link, not a fetch: the browser must navigate so Google can take over the page. */
export const GOOGLE_LOGIN_URL = '/api/auth/google';

/** Also a plain link: the browser navigates to Slack's consent screen and back. */
export const SLACK_INSTALL_URL = '/api/integrations/slack/install';

export const api = {
  me: () => apiFetch<MeResponse>('/auth/me'),
  logout: () => apiFetch<void>('/auth/logout', { method: 'POST' }),
  slackStatus: () => apiFetch<SlackStatus>('/integrations/slack'),
  slackTest: () => apiFetch<{ ok: true }>('/integrations/slack/test', { method: 'POST' }),
  slackDisconnect: () => apiFetch<void>('/integrations/slack', { method: 'DELETE' }),
};

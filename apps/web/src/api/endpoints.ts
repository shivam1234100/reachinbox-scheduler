import type {
  ConfigResponse,
  CreateCampaignRequest,
  CreateCampaignResponse,
  EmailCounts,
  EmailDetail,
  EmailRow,
  MeResponse,
  Paginated,
  SearchResponse,
  SenderSummary,
  SlackStatus,
  Tab,
} from '@reachinbox/shared';
import { apiFetch } from './client';

/** A plain link, not a fetch: the browser must navigate so Google can take over the page. */
export const GOOGLE_LOGIN_URL = '/api/auth/google';

/** Also a plain link: the browser navigates to Slack's consent screen and back. */
export const SLACK_INSTALL_URL = '/api/integrations/slack/install';

/** Builds `?a=1&b=2`, skipping values that are undefined. */
function query(params: Record<string, string | number | undefined>): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined) search.set(key, String(value));
  }
  const text = search.toString();
  return text ? `?${text}` : '';
}

export interface ListEmailsParams {
  tab: Tab;
  cursor?: string;
  limit?: number;
}

export interface SearchEmailsParams {
  q: string;
  tab: Tab;
  page: number;
  size?: number;
}

export const api = {
  me: () => apiFetch<MeResponse>('/auth/me'),
  logout: () => apiFetch<void>('/auth/logout', { method: 'POST' }),
  logoutAll: () => apiFetch<void>('/auth/logout-all', { method: 'POST' }),

  config: () => apiFetch<ConfigResponse>('/config'),
  senders: () => apiFetch<SenderSummary[]>('/senders'),

  listEmails: ({ tab, cursor, limit }: ListEmailsParams) =>
    apiFetch<Paginated<EmailRow>>(`/emails${query({ tab, cursor, limit })}`),
  emailCounts: () => apiFetch<EmailCounts>('/emails/counts'),
  emailDetail: (id: string) => apiFetch<EmailDetail>(`/emails/${encodeURIComponent(id)}`),
  searchEmails: ({ q, tab, page, size }: SearchEmailsParams) =>
    apiFetch<SearchResponse>(`/emails/search${query({ q, tab, page, size })}`),

  /** The Idempotency-Key makes a double click or a retry safe: the same key gives the same campaign. */
  createCampaign: (body: CreateCampaignRequest, idempotencyKey: string) =>
    apiFetch<CreateCampaignResponse>('/campaigns', {
      method: 'POST',
      body,
      headers: { 'Idempotency-Key': idempotencyKey },
    }),

  slackStatus: () => apiFetch<SlackStatus>('/integrations/slack'),
  slackTest: () => apiFetch<{ ok: true }>('/integrations/slack/test', { method: 'POST' }),
  slackDisconnect: () => apiFetch<void>('/integrations/slack', { method: 'DELETE' }),
};

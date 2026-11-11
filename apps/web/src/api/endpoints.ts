import type { MeResponse } from '@reachinbox/shared';
import { apiFetch } from './client';

/** A plain link, not a fetch: the browser must navigate so Google can take over the page. */
export const GOOGLE_LOGIN_URL = '/api/auth/google';

export const api = {
  me: () => apiFetch<MeResponse>('/auth/me'),
  logout: () => apiFetch<void>('/auth/logout', { method: 'POST' }),
};

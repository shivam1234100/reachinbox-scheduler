import { vi } from 'vitest';

/** Each handler returns a fresh Response (a body can only be read once) or throws. */
type Handler = () => Response | Promise<Response>;

export interface RecordedCall {
  key: string;
  init?: RequestInit;
}

export const json = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });

export const noContent = (): Response => new Response(null, { status: 204 });

export const apiError = (status: number, code: string, message: string): Response =>
  json(status, { error: { code, message } });

/** Slack status as the API reports it before anyone connects. */
export const SLACK_NOT_CONNECTED = {
  configured: true,
  connected: false,
  teamName: null,
  channel: null,
  connectedAt: null,
};

/** What the dashboard asks for on every signed-in page, so tests get quiet defaults for it. */
const defaultHandlers: Record<string, Handler> = {
  'GET /api/integrations/slack': () => json(200, SLACK_NOT_CONNECTED),
  'GET /api/emails/counts': () => json(200, { scheduled: 0, sent: 0, failed: 0 }),
  'GET /api/emails': () => json(200, { items: [], nextCursor: null }),
  'GET /api/config': () =>
    json(200, {
      maxEmailsPerHour: 200,
      minDelayBetweenSendsMs: 2000,
      maxRecipients: 10000,
      bullBoardPath: '/admin/queues',
    }),
};

/**
 * Replaces fetch with a stub of OUR OWN API, keyed `"METHOD /api/path"`. Any request without a
 * handler fails the test loudly. This does not mock Google: no test follows the Google redirect.
 */
export function stubApi(overrides: Record<string, Handler>) {
  const handlers = { ...defaultHandlers, ...overrides };
  const calls: RecordedCall[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const key = `${init?.method ?? 'GET'} ${String(input)}`;
      calls.push({ key, init });
      // A handler can be keyed with the exact query string, or without it to match any query.
      const handler = handlers[key] ?? handlers[key.split('?')[0]!];
      if (!handler) throw new Error(`Unexpected request in test: ${key}`);
      return handler();
    }),
  );
  return {
    calls,
    count: (key: string) => calls.filter((call) => call.key === key).length,
  };
}

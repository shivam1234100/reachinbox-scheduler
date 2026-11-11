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

/**
 * Replaces fetch with a stub of OUR OWN API, keyed `"METHOD /api/path"`. Any request without a
 * handler fails the test loudly. This does not mock Google: no test follows the Google redirect.
 */
export function stubApi(handlers: Record<string, Handler>) {
  const calls: RecordedCall[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const key = `${init?.method ?? 'GET'} ${String(input)}`;
      calls.push({ key, init });
      const handler = handlers[key];
      if (!handler) throw new Error(`Unexpected request in test: ${key}`);
      return handler();
    }),
  );
  return {
    calls,
    count: (key: string) => calls.filter((call) => call.key === key).length,
  };
}

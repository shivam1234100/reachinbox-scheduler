import { apiErrorSchema } from '@reachinbox/shared';

/** An error response from the API (or a network failure, status 0), with its machine code. */
export class ApiRequestError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details?: unknown;

  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message);
    this.name = 'ApiRequestError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

const GATEWAY_STATUSES = new Set([502, 503, 504]);

export const isUnauthorized = (err: unknown): boolean =>
  err instanceof ApiRequestError && err.status === 401;

interface RequestOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  body?: unknown;
  headers?: Record<string, string>;
  signal?: AbortSignal;
}

async function readBody(response: Response): Promise<unknown> {
  const text = await response.text();
  if (!text) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/**
 * Typed fetch wrapper for the API. It only ever calls relative /api URLs (Vite proxies them
 * in development) and always sends the session cookie.
 */
export async function apiFetch<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const { method = 'GET', body, headers, signal } = options;

  let response: Response;
  try {
    response = await fetch(`/api${path}`, {
      method,
      credentials: 'include',
      signal,
      headers: {
        Accept: 'application/json',
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...headers,
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') throw err;
    throw new ApiRequestError(
      0,
      'NETWORK_ERROR',
      'Could not reach the server. Check your connection and try again.',
    );
  }

  const payload = await readBody(response);
  if (!response.ok) {
    // The API's own error body always wins: it says what actually went wrong (for example
    // 503 SEARCH_UNAVAILABLE, which is about Elasticsearch and not about the server being down).
    const parsed = apiErrorSchema.safeParse(payload);
    if (parsed.success) {
      throw new ApiRequestError(
        response.status,
        parsed.data.error.code,
        parsed.data.error.message,
        parsed.data.error.details,
      );
    }
    // No API error body: a proxy or gateway answering for a server that is down or restarting.
    if (GATEWAY_STATUSES.has(response.status)) {
      throw new ApiRequestError(
        response.status,
        'SERVER_UNAVAILABLE',
        'The server is unavailable right now. Please try again in a moment.',
      );
    }
    throw new ApiRequestError(response.status, 'HTTP_ERROR', `Request failed (${response.status})`);
  }
  return payload as T;
}

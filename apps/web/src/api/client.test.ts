import { describe, expect, it, vi } from 'vitest';
import { apiError, json, noContent, stubApi } from '../test/fakeApi';
import { ApiRequestError, apiFetch, isUnauthorized } from './client';

describe('apiFetch', () => {
  it('calls the relative /api URL and always sends the session cookie', async () => {
    const api = stubApi({ 'GET /api/auth/me': () => json(200, { id: '1' }) });
    await expect(apiFetch('/auth/me')).resolves.toEqual({ id: '1' });
    expect(api.calls[0]?.init).toMatchObject({ method: 'GET', credentials: 'include' });
  });

  it('sends JSON bodies with a content type', async () => {
    const api = stubApi({ 'POST /api/things': () => json(201, { ok: true }) });
    await apiFetch('/things', { method: 'POST', body: { a: 1 } });
    const init = api.calls[0]?.init;
    expect(init?.body).toBe('{"a":1}');
    expect(init?.headers).toMatchObject({ 'Content-Type': 'application/json' });
  });

  it('returns undefined for 204 No Content', async () => {
    stubApi({ 'POST /api/auth/logout': noContent });
    await expect(apiFetch('/auth/logout', { method: 'POST' })).resolves.toBeUndefined();
  });

  it('turns the API error shape into an ApiRequestError', async () => {
    stubApi({ 'GET /api/x': () => apiError(400, 'VALIDATION_ERROR', 'Subject is required') });
    const err = await apiFetch('/x').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiRequestError);
    expect(err).toMatchObject({
      status: 400,
      code: 'VALIDATION_ERROR',
      message: 'Subject is required',
    });
  });

  it('falls back to a generic error when the body is not the API error shape', async () => {
    stubApi({ 'GET /api/x': () => new Response('<html>Oops</html>', { status: 500 }) });
    const err = await apiFetch('/x').catch((e: unknown) => e);
    expect(err).toMatchObject({ status: 500, code: 'HTTP_ERROR', message: 'Request failed (500)' });
  });

  it.each([502, 503, 504])(
    'explains a %i from the proxy as "server unavailable"',
    async (status) => {
      stubApi({ 'GET /api/x': () => new Response('Bad gateway', { status }) });
      const err = await apiFetch('/x').catch((e: unknown) => e);
      expect(err).toMatchObject({ status, code: 'SERVER_UNAVAILABLE' });
      expect((err as Error).message).toMatch(/server is unavailable/i);
    },
  );

  it('reports a network failure as status 0 with a readable message', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')));
    const err = await apiFetch('/x').catch((e: unknown) => e);
    expect(err).toMatchObject({ status: 0, code: 'NETWORK_ERROR' });
    expect((err as Error).message).toMatch(/could not reach the server/i);
  });

  it('lets an aborted request propagate as an AbortError, not a network error', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new DOMException('aborted', 'AbortError')));
    await expect(apiFetch('/x')).rejects.toMatchObject({ name: 'AbortError' });
  });
});

describe('isUnauthorized', () => {
  it('is true only for a 401 ApiRequestError', () => {
    expect(isUnauthorized(new ApiRequestError(401, 'UNAUTHORIZED', 'no'))).toBe(true);
    expect(isUnauthorized(new ApiRequestError(403, 'FORBIDDEN', 'no'))).toBe(false);
    expect(isUnauthorized(new Error('401'))).toBe(false);
  });
});

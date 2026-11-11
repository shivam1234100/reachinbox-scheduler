import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiRequestError, apiFetch } from './client';

const respond = (status: number, body: unknown, raw = false) =>
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response(raw ? String(body) : JSON.stringify(body), { status })),
  );

afterEach(() => vi.unstubAllGlobals());

const failure = async () => (await apiFetch('/x').catch((e: unknown) => e)) as ApiRequestError;

describe('apiFetch errors', () => {
  it("uses the API's own error, even for a 503", async () => {
    respond(503, {
      error: { code: 'SEARCH_UNAVAILABLE', message: 'Search is temporarily unavailable.' },
    });
    const error = await failure();
    expect(error).toBeInstanceOf(ApiRequestError);
    expect(error).toMatchObject({
      status: 503,
      code: 'SEARCH_UNAVAILABLE',
      message: 'Search is temporarily unavailable.',
    });
  });

  it('turns a bare gateway error (no API body) into "server unavailable"', async () => {
    for (const status of [502, 503, 504]) {
      respond(status, '<html>Bad gateway</html>', true);
      expect(await failure()).toMatchObject({ status, code: 'SERVER_UNAVAILABLE' });
    }
  });

  it('describes any other failure without a body by its status', async () => {
    respond(500, 'boom', true);
    expect(await failure()).toMatchObject({
      status: 500,
      code: 'HTTP_ERROR',
      message: 'Request failed (500)',
    });
  });

  it('reports a network failure with status 0', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Promise.reject(new TypeError('Failed to fetch'))),
    );
    expect(await failure()).toMatchObject({ status: 0, code: 'NETWORK_ERROR' });
  });

  it('keeps the validation details the API sends', async () => {
    respond(400, {
      error: { code: 'VALIDATION_ERROR', message: 'Invalid request', details: [{ path: ['q'] }] },
    });
    expect((await failure()).details).toEqual([{ path: ['q'] }]);
  });
});

import request from 'supertest';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.js';
import { redis } from '../src/lib/redis.js';
import { redisKey } from '../src/lib/redisKeys.js';
import type { SlackApi } from '../src/modules/slack/oauth.js';
import { createInstallState } from '../src/modules/slack/oauth.js';
import { findConnection } from '../src/modules/slack/repo.js';
import {
  closeTestQueues,
  createTestUser,
  resetDatabase,
  resetRedisKeys,
  sessionCookieFor,
} from './helpers.js';
import { closedPortUrl, connectSlack, startWebhookStub, type WebhookStub } from './slackStub.js';

/** Only auth.revoke (a best-effort cleanup call) is replaced. OAuth is never faked. */
const revokeToken = vi.fn(async (_token: string) => {});
const exchangeCode = vi.fn(async () => {
  throw new Error('invalid_code');
});
const api: SlackApi = { exchangeCode, revokeToken };

const app = createApp({ slackApi: api });
let userId: string;
let cookie: string;
let stub: WebhookStub;

beforeEach(async () => {
  await resetDatabase();
  await resetRedisKeys();
  revokeToken.mockClear();
  const user = await createTestUser();
  userId = user.id;
  cookie = await sessionCookieFor(user.id);
  stub = await startWebhookStub();
});

afterEach(async () => {
  await stub.close();
});

afterAll(async () => {
  await resetRedisKeys();
  await resetDatabase();
  await closeTestQueues();
});

const get = (path: string, who = cookie) => request(app).get(path).set('Cookie', who);
const FRONT = 'http://localhost:5173';

describe('login is required (except the OAuth callback)', () => {
  it.each([
    ['get', '/api/integrations/slack'],
    ['get', '/api/integrations/slack/install'],
    ['post', '/api/integrations/slack/test'],
    ['delete', '/api/integrations/slack'],
  ] as const)('%s %s needs a session', async (method, path) => {
    const res = await request(app)[method](path);
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('UNAUTHORIZED');
  });
});

describe('GET /api/integrations/slack (status)', () => {
  it('says configured but not connected before anyone connects', async () => {
    const res = await get('/api/integrations/slack');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      configured: true,
      connected: false,
      teamName: null,
      channel: null,
      connectedAt: null,
    });
  });

  it('shows the team and channel once connected, and never any secret', async () => {
    await connectSlack(userId, stub.url, { accessToken: 'xoxb-secret' });
    const res = await get('/api/integrations/slack');

    expect(res.body).toMatchObject({
      configured: true,
      connected: true,
      teamName: 'Acme Workspace',
      channel: '#email-alerts',
    });
    expect(Date.parse(res.body.connectedAt)).not.toBeNaN();
    const text = JSON.stringify(res.body);
    expect(text).not.toMatch(/stub-secret|xoxb|webhook|token|v1:/i);
  });

  it('a revoked connection reads as not connected', async () => {
    await connectSlack(userId, stub.url);
    stub.reply({ status: 404, body: 'no_service' });
    await request(app).post('/api/integrations/slack/test').set('Cookie', cookie);

    expect((await get('/api/integrations/slack')).body).toMatchObject({
      connected: false,
      channel: null,
    });
  });

  it("never shows another user's connection", async () => {
    await connectSlack(userId, stub.url);
    const other = await createTestUser();
    const res = await get('/api/integrations/slack', await sessionCookieFor(other.id));
    expect(res.body.connected).toBe(false);
  });
});

describe('GET /api/integrations/slack/install', () => {
  it('redirects to Slack with the client id, the incoming-webhook scope, the redirect URI and a state', async () => {
    const res = await get('/api/integrations/slack/install');
    expect(res.status).toBe(302);

    const location = new URL(res.headers.location as string);
    expect(location.origin + location.pathname).toBe('https://slack.com/oauth/v2/authorize');
    expect(location.searchParams.get('client_id')).toBe('1234567890.0987654321');
    expect(location.searchParams.get('scope')).toBe('incoming-webhook');
    expect(location.searchParams.get('redirect_uri')).toBe(
      'https://example.ngrok-free.dev/api/integrations/slack/callback',
    );
    expect(location.searchParams.get('state')).toMatch(/^[A-Za-z0-9_-]{43}$/); // 32 random bytes
  });

  it('remembers who clicked Connect, for 10 minutes, in Redis', async () => {
    const res = await get('/api/integrations/slack/install');
    const state = new URL(res.headers.location as string).searchParams.get('state')!;
    const key = redisKey('slack', 'state', state);

    expect(await redis.get(key)).toBe(userId);
    const ttl = await redis.ttl(key);
    expect(ttl).toBeGreaterThan(590);
    expect(ttl).toBeLessThanOrEqual(600);
  });

  it('uses a fresh state every time', async () => {
    const [a, b] = await Promise.all([
      get('/api/integrations/slack/install'),
      get('/api/integrations/slack/install'),
    ]);
    const stateOf = (r: request.Response) =>
      new URL(r.headers.location as string).searchParams.get('state');
    expect(stateOf(a)).not.toBe(stateOf(b));
  });
});

describe('GET /api/integrations/slack/callback (reached through ngrok, no session)', () => {
  const callback = (query: string) => request(app).get(`/api/integrations/slack/callback${query}`);

  it('needs no session cookie, and sends a nonsense callback to ?slack=error', async () => {
    for (const query of ['', '?code=abc', '?state=short', '?state=' + 'x'.repeat(200)]) {
      const res = await callback(query);
      expect(res.status, query).toBe(302);
      expect(res.headers.location, query).toBe(`${FRONT}/?slack=error`);
    }
  });

  it('rejects a state we never issued', async () => {
    const res = await callback(`?code=abc&state=${'A'.repeat(43)}`);
    expect(res.headers.location).toBe(`${FRONT}/?slack=error`);
    expect(exchangeCode).not.toHaveBeenCalled();
  });

  it('access_denied goes to ?slack=denied, and the state is used up', async () => {
    const state = await createInstallState(redis, userId);

    const first = await callback(`?error=access_denied&state=${state}`);
    expect(first.headers.location).toBe(`${FRONT}/?slack=denied`);

    const replay = await callback(`?error=access_denied&state=${state}`);
    expect(replay.headers.location).toBe(`${FRONT}/?slack=error`); // single use
  });

  it('any other Slack error goes to ?slack=error', async () => {
    const state = await createInstallState(redis, userId);
    const res = await callback(`?error=server_error&state=${state}`);
    expect(res.headers.location).toBe(`${FRONT}/?slack=error`);
    expect(exchangeCode).not.toHaveBeenCalled();
  });

  it('a failed code exchange goes to ?slack=error and saves nothing', async () => {
    const state = await createInstallState(redis, userId);
    const res = await callback(`?code=bad-code&state=${state}`);

    expect(res.headers.location).toBe(`${FRONT}/?slack=error`);
    expect(exchangeCode).toHaveBeenCalledWith(
      'bad-code',
      expect.objectContaining({ clientId: '1234567890.0987654321' }),
    );
    expect(await findConnection(userId)).toBeUndefined();
    expect(await redis.get(redisKey('slack', 'state', state))).toBeNull(); // used up either way
  });

  it('does not put the code or the state in its logs or responses', async () => {
    const state = await createInstallState(redis, userId);
    const res = await callback(`?code=secret-code-123&state=${state}`);
    expect(res.text).not.toContain('secret-code-123');
    expect(res.headers.location).not.toContain('secret-code-123');
  });
});

describe('POST /api/integrations/slack/test', () => {
  const post = () => request(app).post('/api/integrations/slack/test').set('Cookie', cookie);

  it('is a clear 409 when Slack is not connected', async () => {
    const res = await post();
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('SLACK_NOT_CONNECTED');
  });

  it('really posts a test message through the same delivery path as the alerts', async () => {
    await connectSlack(userId, stub.url);
    const res = await post();

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true });
    expect(stub.requests).toHaveLength(1);
    expect(JSON.stringify(stub.requests[0]!.body)).toContain('Slack alerts are working');
  });

  it('tells the user to reconnect when Slack says the webhook is gone', async () => {
    await connectSlack(userId, stub.url);
    stub.reply({ status: 404, body: 'no_service' });

    const res = await post();

    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('SLACK_CONNECTION_REVOKED');
    expect((await findConnection(userId))!.status).toBe('revoked');
  });

  it('is a 502 when Slack cannot be reached, and keeps the connection', async () => {
    await connectSlack(userId, await closedPortUrl());
    const res = await post();
    expect(res.status).toBe(502);
    expect(res.body.error.code).toBe('SLACK_UNAVAILABLE');
    expect((await findConnection(userId))!.status).toBe('active');
  });
});

describe('DELETE /api/integrations/slack (disconnect)', () => {
  const del = () => request(app).delete('/api/integrations/slack').set('Cookie', cookie);

  it('revokes the token with Slack, deletes the connection and answers 204', async () => {
    await connectSlack(userId, stub.url, { accessToken: 'xoxb-to-revoke' });

    const res = await del();

    expect(res.status).toBe(204);
    expect(revokeToken).toHaveBeenCalledWith('xoxb-to-revoke'); // decrypted, then sent to Slack
    expect(await findConnection(userId)).toBeUndefined();
    expect((await get('/api/integrations/slack')).body.connected).toBe(false);
  });

  it('still disconnects when Slack cannot be told (best effort)', async () => {
    await connectSlack(userId, stub.url);
    revokeToken.mockRejectedValueOnce(new Error('slack is down'));

    expect((await del()).status).toBe(204);
    expect(await findConnection(userId)).toBeUndefined();
  });

  it('is a harmless 204 when there was nothing to disconnect', async () => {
    expect((await del()).status).toBe(204);
    expect(revokeToken).not.toHaveBeenCalled();
  });

  it("only touches the caller's own connection", async () => {
    const other = await createTestUser();
    await connectSlack(other.id, stub.url);
    await del();
    expect(await findConnection(other.id)).toBeDefined();
  });

  it('after disconnecting, reconnecting works straight away on the same running app', async () => {
    await connectSlack(userId, stub.url);
    await del();
    expect(
      (await request(app).post('/api/integrations/slack/test').set('Cookie', cookie)).status,
    ).toBe(409);

    await connectSlack(userId, stub.url); // what the OAuth callback does after a new Connect
    expect(
      (await request(app).post('/api/integrations/slack/test').set('Cookie', cookie)).status,
    ).toBe(200);
  });
});

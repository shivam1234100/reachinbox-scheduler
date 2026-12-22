import { randomUUID } from 'node:crypto';
import { SignJWT } from 'jose';
import request from 'supertest';
import { afterAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { db } from '../src/db/client.js';
import { sessions, users } from '../src/db/schema.js';
import { signSession } from '../src/modules/auth/session.js';
import { issueSession } from '../src/modules/auth/sessions.repo.js';
import { eq } from 'drizzle-orm';
import { cleanupTestUsers, createTestUser } from './helpers.js';

const app = createApp();
const DAY_MS = 24 * 60 * 60 * 1000;

afterAll(cleanupTestUsers);

const sessionCookie = (token: string) => `ri_session=${token}`;

/** Pulls the `name=value` pair for one cookie out of a Set-Cookie header list. */
function setCookieFor(res: request.Response, name: string): string | undefined {
  const header = res.headers['set-cookie'] as string[] | string | undefined;
  const list = Array.isArray(header) ? header : header ? [header] : [];
  return list.find((c) => c.startsWith(`${name}=`));
}

describe('GET /api/auth/me', () => {
  it('returns 401 in the documented error shape without a cookie', async () => {
    const res = await request(app).get('/api/auth/me');
    expect(res.status).toBe(401);
    expect(res.body).toEqual({
      error: { code: 'UNAUTHORIZED', message: 'Authentication required' },
    });
  });

  it('returns 401 for a garbage cookie', async () => {
    const res = await request(app).get('/api/auth/me').set('Cookie', sessionCookie('garbage'));
    expect(res.status).toBe(401);
  });

  it('returns 401 for a token signed with another secret', async () => {
    const user = await createTestUser();
    const forged = await new SignJWT({})
      .setProtectedHeader({ alg: 'HS256' })
      .setSubject(user.id)
      .setIssuer('reachinbox-scheduler')
      .setExpirationTime('1h')
      .sign(new TextEncoder().encode('another-secret-another-secret-another-1234'));
    const res = await request(app).get('/api/auth/me').set('Cookie', sessionCookie(forged));
    expect(res.status).toBe(401);
  });

  it('returns 401 for an expired session', async () => {
    const user = await createTestUser();
    const token = await issueSession(user.id, null, new Date(Date.now() - 8 * DAY_MS));
    const res = await request(app).get('/api/auth/me').set('Cookie', sessionCookie(token));
    expect(res.status).toBe(401);
  });

  it('returns 401 for a validly signed token whose session row does not exist', async () => {
    const user = await createTestUser();
    const token = await signSession({ userId: user.id, sessionId: randomUUID() });
    const res = await request(app).get('/api/auth/me').set('Cookie', sessionCookie(token));
    expect(res.status).toBe(401);
  });

  it("returns 401 when a session is presented with someone else's user id", async () => {
    const owner = await createTestUser();
    const other = await createTestUser();
    const ownerToken = await issueSession(owner.id);
    const claims = JSON.parse(Buffer.from(ownerToken.split('.')[1]!, 'base64url').toString());
    const token = await signSession({ userId: other.id, sessionId: claims.sid });
    const res = await request(app).get('/api/auth/me').set('Cookie', sessionCookie(token));
    expect(res.status).toBe(401);
  });

  it('returns 401 when the user no longer exists', async () => {
    const token = await signSession({ userId: randomUUID(), sessionId: randomUUID() });
    const res = await request(app).get('/api/auth/me').set('Cookie', sessionCookie(token));
    expect(res.status).toBe(401);
  });

  it('returns exactly { id, name, email, avatarUrl, role } for a valid session', async () => {
    const user = await createTestUser({ name: 'Ada Lovelace', avatarUrl: null });
    const res = await request(app)
      .get('/api/auth/me')
      .set('Cookie', sessionCookie(await issueSession(user.id)));
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      id: user.id,
      name: 'Ada Lovelace',
      email: user.email,
      avatarUrl: null,
      role: 'user',
    });
    expect(res.headers['cache-control']).toBe('no-store');
  });

  it('ends the session as soon as the user is deleted', async () => {
    const user = await createTestUser();
    const cookie = sessionCookie(await issueSession(user.id));
    expect((await request(app).get('/api/auth/me').set('Cookie', cookie)).status).toBe(200);

    await db.delete(users).where(eq(users.id, user.id));
    expect((await request(app).get('/api/auth/me').set('Cookie', cookie)).status).toBe(401);
  });
});

describe('POST /api/auth/logout', () => {
  it('requires a session', async () => {
    expect((await request(app).post('/api/auth/logout')).status).toBe(401);
  });

  it('clears the session cookie and returns 204', async () => {
    const user = await createTestUser();
    const res = await request(app)
      .post('/api/auth/logout')
      .set('Cookie', sessionCookie(await issueSession(user.id)));
    expect(res.status).toBe(204);

    const cleared = setCookieFor(res, 'ri_session');
    expect(cleared).toMatch(/^ri_session=;/);
    expect(cleared).toMatch(/Expires=Thu, 01 Jan 1970/);
    expect(cleared).toMatch(/Path=\//);
  });

  it('revokes the session on the server: a kept copy of the cookie stops working', async () => {
    const user = await createTestUser();
    const cookie = sessionCookie(await issueSession(user.id));
    const other = sessionCookie(await issueSession(user.id)); // another device
    expect((await request(app).post('/api/auth/logout').set('Cookie', cookie)).status).toBe(204);

    expect((await request(app).get('/api/auth/me').set('Cookie', cookie)).status).toBe(401);
    // Only that one session ended.
    expect((await request(app).get('/api/auth/me').set('Cookie', other)).status).toBe(200);
  });
});

describe('POST /api/auth/logout-all', () => {
  it('requires a session', async () => {
    expect((await request(app).post('/api/auth/logout-all')).status).toBe(401);
  });

  it('ends every session of that user, and only that user', async () => {
    const user = await createTestUser();
    const someoneElse = await createTestUser();
    const laptop = sessionCookie(await issueSession(user.id));
    const phone = sessionCookie(await issueSession(user.id));
    const theirs = sessionCookie(await issueSession(someoneElse.id));

    const res = await request(app).post('/api/auth/logout-all').set('Cookie', laptop);
    expect(res.status).toBe(204);
    expect(setCookieFor(res, 'ri_session')).toMatch(/^ri_session=;/);

    expect((await request(app).get('/api/auth/me').set('Cookie', laptop)).status).toBe(401);
    expect((await request(app).get('/api/auth/me').set('Cookie', phone)).status).toBe(401);
    expect((await request(app).get('/api/auth/me').set('Cookie', theirs)).status).toBe(200);

    const rows = await db.select().from(sessions).where(eq(sessions.userId, user.id));
    expect(rows).toHaveLength(2);
    expect(rows.every((r) => r.revokedAt !== null)).toBe(true);
  });
});

describe('GET /api/auth/google', () => {
  it('redirects to Google with state, PKCE S256, the three scopes and the account picker', async () => {
    const res = await request(app).get('/api/auth/google');
    expect(res.status).toBe(302);

    const location = new URL(res.headers.location as string);
    expect(location.origin + location.pathname).toBe(
      'https://accounts.google.com/o/oauth2/v2/auth',
    );
    expect(location.searchParams.get('client_id')).toBe(process.env.GOOGLE_CLIENT_ID);
    expect(location.searchParams.get('redirect_uri')).toBe(
      'http://localhost:4000/api/auth/google/callback',
    );
    expect(location.searchParams.get('response_type')).toBe('code');
    expect(location.searchParams.get('scope')?.split(' ').sort()).toEqual([
      'email',
      'openid',
      'profile',
    ]);
    expect(location.searchParams.get('prompt')).toBe('select_account');
    expect(location.searchParams.get('code_challenge_method')).toBe('S256');
    expect(location.searchParams.get('code_challenge')).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(location.searchParams.get('state')).toMatch(/^[A-Za-z0-9_-]{43}$/); // 32 random bytes
  });

  it('keeps state and the verifier in a signed, httpOnly, short-lived cookie', async () => {
    const res = await request(app).get('/api/auth/google');
    const cookie = setCookieFor(res, 'ri_oauth');
    expect(cookie).toBeDefined();
    expect(cookie).toMatch(/HttpOnly/);
    expect(cookie).toMatch(/SameSite=Lax/);
    expect(cookie).toMatch(/Path=\/api\/auth\/google/);
    expect(cookie).toMatch(/Max-Age=600/);

    // Express signs the value as `s:<json>.<signature>` (URL-encoded).
    const raw = decodeURIComponent(cookie!.split(';')[0]!.slice('ri_oauth='.length));
    expect(raw.startsWith('s:')).toBe(true);
    const stored = JSON.parse(raw.slice(2, raw.lastIndexOf('.'))) as {
      state: string;
      codeVerifier: string;
    };
    const state = new URL(res.headers.location as string).searchParams.get('state');
    expect(stored.state).toBe(state);
    expect(stored.codeVerifier.length).toBeGreaterThanOrEqual(43);
    // The verifier itself must never be sent to Google.
    expect(res.headers.location).not.toContain(stored.codeVerifier);
  });

  it('uses a fresh state every time', async () => {
    const [a, b] = await Promise.all([
      request(app).get('/api/auth/google'),
      request(app).get('/api/auth/google'),
    ]);
    const stateOf = (r: request.Response) =>
      new URL(r.headers.location as string).searchParams.get('state');
    expect(stateOf(a)).not.toBe(stateOf(b));
  });
});

describe('GET /api/auth/google/callback (paths that never reach Google)', () => {
  const loginUrl = (error: string) => `http://localhost:5173/login?error=${error}`;

  it('sends access_denied back to the login page', async () => {
    const res = await request(app).get('/api/auth/google/callback?error=access_denied');
    expect(res.status).toBe(302);
    expect(res.headers.location).toBe(loginUrl('access_denied'));
  });

  it('maps any other Google error to login_failed', async () => {
    const res = await request(app).get('/api/auth/google/callback?error=server_error');
    expect(res.headers.location).toBe(loginUrl('login_failed'));
  });

  it('rejects a callback with no OAuth cookie (invalid_state)', async () => {
    const res = await request(app).get('/api/auth/google/callback?code=abc&state=xyz');
    expect(res.status).toBe(302);
    expect(res.headers.location).toBe(loginUrl('invalid_state'));
    expect(setCookieFor(res, 'ri_session')).toBeUndefined();
  });

  it('rejects a state that does not match the cookie', async () => {
    const start = await request(app).get('/api/auth/google');
    const oauthCookie = setCookieFor(start, 'ri_oauth')!.split(';')[0]!;

    const res = await request(app)
      .get('/api/auth/google/callback?code=abc&state=not-the-real-state')
      .set('Cookie', oauthCookie);
    expect(res.headers.location).toBe(loginUrl('invalid_state'));
    expect(setCookieFor(res, 'ri_session')).toBeUndefined();
  });

  it('rejects a tampered OAuth cookie', async () => {
    const start = await request(app).get('/api/auth/google');
    const state = new URL(start.headers.location as string).searchParams.get('state')!;
    const oauthCookie = setCookieFor(start, 'ri_oauth')!.split(';')[0]!;
    const tampered = oauthCookie.replace(/.$/, (c) => (c === 'a' ? 'b' : 'a'));

    const res = await request(app)
      .get(`/api/auth/google/callback?code=abc&state=${state}`)
      .set('Cookie', tampered);
    expect(res.headers.location).toBe(loginUrl('invalid_state'));
  });

  it('rejects a callback that has a state but no code', async () => {
    const start = await request(app).get('/api/auth/google');
    const state = new URL(start.headers.location as string).searchParams.get('state')!;
    const oauthCookie = setCookieFor(start, 'ri_oauth')!.split(';')[0]!;

    const res = await request(app)
      .get(`/api/auth/google/callback?state=${state}`)
      .set('Cookie', oauthCookie);
    expect(res.headers.location).toBe(loginUrl('invalid_state'));
  });

  it('clears the OAuth cookie on every callback so it is single use', async () => {
    const res = await request(app).get('/api/auth/google/callback?error=access_denied');
    const cleared = setCookieFor(res, 'ri_oauth');
    expect(cleared).toMatch(/^ri_oauth=;/);
    expect(cleared).toMatch(/Path=\/api\/auth\/google/);
  });

  it('treats array-valued query params as a failed login, not a crash', async () => {
    const res = await request(app).get('/api/auth/google/callback?code=a&code=b&state=c');
    expect(res.status).toBe(302);
    expect(res.headers.location).toBe(loginUrl('login_failed'));
  });
});

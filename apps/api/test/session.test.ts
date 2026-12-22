import { randomUUID } from 'node:crypto';
import { SignJWT } from 'jose';
import { describe, expect, it } from 'vitest';
import { SESSION_TTL_SECONDS, signSession, verifySession } from '../src/modules/auth/session.js';

const DAY_MS = 24 * 60 * 60 * 1000;
const claims = () => ({ userId: randomUUID(), sessionId: randomUUID() });

describe('session tokens', () => {
  it('round-trips the user id and the session id', async () => {
    const c = claims();
    expect(await verifySession(await signSession(c))).toEqual(c);
  });

  it('rejects a token without a session id (issued before sessions were revocable)', async () => {
    const secret = new TextEncoder().encode(process.env.SESSION_SECRET);
    const token = await new SignJWT({})
      .setProtectedHeader({ alg: 'HS256' })
      .setSubject(randomUUID())
      .setIssuer('reachinbox-scheduler')
      .setExpirationTime('1h')
      .sign(secret);
    expect(await verifySession(token)).toBeNull();
  });

  it('lasts 7 days', () => {
    expect(SESSION_TTL_SECONDS).toBe(7 * 24 * 60 * 60);
  });

  it('rejects an expired token', async () => {
    const issued = new Date(Date.now() - 8 * DAY_MS);
    expect(await verifySession(await signSession(claims(), issued))).toBeNull();
  });

  it('accepts a token that is still inside the 7 days', async () => {
    const c = claims();
    const issued = new Date(Date.now() - 6 * DAY_MS);
    expect(await verifySession(await signSession(c, issued))).toEqual(c);
  });

  it('rejects a token signed with a different secret', async () => {
    const forged = await new SignJWT({})
      .setProtectedHeader({ alg: 'HS256' })
      .setSubject(randomUUID())
      .setIssuer('reachinbox-scheduler')
      .setExpirationTime('1h')
      .sign(new TextEncoder().encode('some-other-secret-that-is-long-enough-123'));
    expect(await verifySession(forged)).toBeNull();
  });

  it('rejects a token with the wrong issuer', async () => {
    const secret = new TextEncoder().encode(process.env.SESSION_SECRET);
    const token = await new SignJWT({})
      .setProtectedHeader({ alg: 'HS256' })
      .setSubject(randomUUID())
      .setIssuer('someone-else')
      .setExpirationTime('1h')
      .sign(secret);
    expect(await verifySession(token)).toBeNull();
  });

  it('rejects a subject that is not a UUID', async () => {
    expect(
      await verifySession(await signSession({ userId: 'not-a-uuid', sessionId: randomUUID() })),
    ).toBeNull();
    expect(
      await verifySession(await signSession({ userId: randomUUID(), sessionId: 'nope' })),
    ).toBeNull();
  });

  it('rejects a tampered payload', async () => {
    const [header, , signature] = (await signSession(claims())).split('.');
    const swapped = Buffer.from(JSON.stringify({ sub: randomUUID(), sid: randomUUID() })).toString(
      'base64url',
    );
    expect(await verifySession(`${header}.${swapped}.${signature}`)).toBeNull();
  });

  it('rejects an unsigned (alg none) token', async () => {
    const header = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url');
    const payload = Buffer.from(
      JSON.stringify({ sub: randomUUID(), iss: 'reachinbox-scheduler' }),
    ).toString('base64url');
    expect(await verifySession(`${header}.${payload}.`)).toBeNull();
  });

  it('rejects garbage', async () => {
    expect(await verifySession('')).toBeNull();
    expect(await verifySession('not.a.jwt')).toBeNull();
  });
});

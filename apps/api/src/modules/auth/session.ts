import type { CookieOptions } from 'express';
import { SignJWT, jwtVerify } from 'jose';
import { z } from 'zod';
import { env } from '../../config/env.js';

export const SESSION_COOKIE = 'ri_session';

/** Spec section 12: the session cookie and its JWT last 7 days. */
export const SESSION_TTL_SECONDS = 7 * 24 * 60 * 60;

const ISSUER = 'reachinbox-scheduler';
const key = new TextEncoder().encode(env.SESSION_SECRET);
const claimsSchema = z.object({ sub: z.uuid(), sid: z.uuid() });

export interface SessionClaims {
  userId: string;
  /** The `sessions` row this token belongs to. Revoking the row ends the session. */
  sessionId: string;
}

/**
 * HS256 JWT: the subject is the user id and `sid` the session row. The signature only proves we
 * issued it; requireAuth also checks that the session row is still live, which is what makes
 * logout immediate. `issuedAt` is a parameter so tests can age a token.
 */
export async function signSession(
  { userId, sessionId }: SessionClaims,
  issuedAt: Date = new Date(),
): Promise<string> {
  const iat = Math.floor(issuedAt.getTime() / 1000);
  return new SignJWT({ sid: sessionId })
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject(userId)
    .setIssuer(ISSUER)
    .setIssuedAt(iat)
    .setExpirationTime(iat + SESSION_TTL_SECONDS)
    .sign(key);
}

/** The claims, or null for any token that is forged, expired, malformed or from before `sid`. */
export async function verifySession(token: string): Promise<SessionClaims | null> {
  try {
    const { payload } = await jwtVerify(token, key, { issuer: ISSUER, algorithms: ['HS256'] });
    const parsed = claimsSchema.safeParse(payload);
    return parsed.success ? { userId: parsed.data.sub, sessionId: parsed.data.sid } : null;
  } catch {
    return null;
  }
}

/** Attributes shared by setting and clearing the cookie (a clear must match to take effect). */
const baseCookieOptions = (): CookieOptions => ({
  httpOnly: true,
  sameSite: 'lax',
  secure: env.NODE_ENV === 'production',
  path: '/',
});

export const sessionCookieOptions = (): CookieOptions => ({
  ...baseCookieOptions(),
  maxAge: SESSION_TTL_SECONDS * 1000,
});

export const sessionClearOptions = baseCookieOptions;

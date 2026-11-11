import type { CookieOptions } from 'express';
import { SignJWT, jwtVerify } from 'jose';
import { z } from 'zod';
import { env } from '../../config/env.js';

export const SESSION_COOKIE = 'ri_session';

/** Spec section 12: the session cookie and its JWT last 7 days. */
export const SESSION_TTL_SECONDS = 7 * 24 * 60 * 60;

const ISSUER = 'reachinbox-scheduler';
const key = new TextEncoder().encode(env.SESSION_SECRET);
const userIdSchema = z.uuid();

/** HS256 JWT whose subject is the user id. `issuedAt` is a parameter so tests can age a token. */
export async function signSession(userId: string, issuedAt: Date = new Date()): Promise<string> {
  const iat = Math.floor(issuedAt.getTime() / 1000);
  return new SignJWT({})
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject(userId)
    .setIssuer(ISSUER)
    .setIssuedAt(iat)
    .setExpirationTime(iat + SESSION_TTL_SECONDS)
    .sign(key);
}

/** Returns the user id, or null for any token that is forged, expired or malformed. */
export async function verifySession(token: string): Promise<string | null> {
  try {
    const { payload } = await jwtVerify(token, key, { issuer: ISSUER, algorithms: ['HS256'] });
    const parsed = userIdSchema.safeParse(payload.sub);
    return parsed.success ? parsed.data : null;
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

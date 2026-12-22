import type { LoginError } from '@reachinbox/shared';
import { Router, type CookieOptions, type Request, type Response } from 'express';
import { timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { env } from '../../config/env.js';
import { describeError } from '../../lib/errors.js';
import { GoogleAuthError, createAuthorization, fetchGoogleProfile } from './google.js';
import { currentUser, requireAuth } from './requireAuth.js';
import { SESSION_COOKIE, sessionClearOptions, sessionCookieOptions } from './session.js';
import { issueSession, revokeAllSessions, revokeSession } from './sessions.repo.js';
import { upsertGoogleUser } from './users.repo.js';

/** Holds `state` and the PKCE verifier between the redirect to Google and the callback. */
const OAUTH_COOKIE = 'ri_oauth';
/** Spec section 12: the OAuth cookie is short-lived (10 minutes). */
const OAUTH_COOKIE_MAX_AGE_MS = 10 * 60 * 1000;

// Scoped to the Google routes so it is never sent with other requests. The browser sends it
// on the callback because that is a top-level GET navigation, which SameSite=Lax allows.
const oauthCookieBase = (): CookieOptions => ({
  httpOnly: true,
  sameSite: 'lax',
  secure: env.NODE_ENV === 'production',
  path: '/api/auth/google',
});

const pendingSchema = z.object({ state: z.string().min(1), codeVerifier: z.string().min(1) });
type Pending = z.infer<typeof pendingSchema>;

const callbackQuerySchema = z.object({
  code: z.string().min(1).optional(),
  state: z.string().min(1).optional(),
  error: z.string().min(1).optional(),
});

function readPending(req: Request): Pending | null {
  const raw: unknown = req.signedCookies?.[OAUTH_COOKIE];
  if (typeof raw !== 'string') return null; // missing, or the signature did not verify (false)
  try {
    const parsed = pendingSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

function statesMatch(expected: string, actual: string): boolean {
  const a = Buffer.from(expected);
  const b = Buffer.from(actual);
  return a.length === b.length && timingSafeEqual(a, b);
}

function redirectToLogin(res: Response, error: LoginError): void {
  res.redirect(new URL(`/login?error=${error}`, env.FRONTEND_URL).toString());
}

export const authRouter = Router();

// Step 1: send the browser to Google.
authRouter.get('/google', async (_req, res) => {
  const { url, state, codeVerifier } = await createAuthorization();
  res.cookie(OAUTH_COOKIE, JSON.stringify({ state, codeVerifier }), {
    ...oauthCookieBase(),
    signed: true,
    maxAge: OAUTH_COOKIE_MAX_AGE_MS,
  });
  res.redirect(url);
});

// Step 2: Google sends the browser back here with ?code&state (or ?error).
authRouter.get('/google/callback', async (req, res) => {
  const pending = readPending(req);
  res.clearCookie(OAUTH_COOKIE, oauthCookieBase()); // single use, whatever happens next

  const query = callbackQuerySchema.safeParse(req.query);
  if (!query.success) return redirectToLogin(res, 'login_failed');
  if (query.data.error) {
    return redirectToLogin(
      res,
      query.data.error === 'access_denied' ? 'access_denied' : 'login_failed',
    );
  }

  const { code, state } = query.data;
  if (!pending || !code || !state || !statesMatch(pending.state, state)) {
    return redirectToLogin(res, 'invalid_state');
  }

  try {
    const profile = await fetchGoogleProfile(code, pending.codeVerifier);
    const user = await upsertGoogleUser(profile);
    const token = await issueSession(user.id, req.get('user-agent') ?? null);
    res.cookie(SESSION_COOKIE, token, sessionCookieOptions());
    res.redirect(new URL('/scheduled', env.FRONTEND_URL).toString());
  } catch (err) {
    // Log the reason, never the code or tokens.
    req.log.warn({ err: describeError(err) }, 'google login failed');
    redirectToLogin(res, err instanceof GoogleAuthError ? err.code : 'login_failed');
  }
});

authRouter.get('/me', requireAuth, (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.json(currentUser(req));
});

// Revokes this session in the database, so the cookie is dead even if a copy of it survives.
authRouter.post('/logout', requireAuth, async (req, res) => {
  if (req.sessionId) await revokeSession(req.sessionId);
  res.clearCookie(SESSION_COOKIE, sessionClearOptions());
  res.status(204).end();
});

// Ends every session of this user, on every device (for a lost laptop or a leaked cookie).
authRouter.post('/logout-all', requireAuth, async (req, res) => {
  await revokeAllSessions(currentUser(req).id);
  res.clearCookie(SESSION_COOKIE, sessionClearOptions());
  res.status(204).end();
});

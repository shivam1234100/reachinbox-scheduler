import type { LoginError } from '@reachinbox/shared';
import { CodeChallengeMethod, OAuth2Client } from 'google-auth-library';
import { randomBytes } from 'node:crypto';
import { env } from '../../config/env.js';
import type { GoogleProfile } from './users.repo.js';

/** Only non-sensitive scopes, so Google needs no app verification. */
export const GOOGLE_SCOPES = ['openid', 'email', 'profile'];

const client = new OAuth2Client({
  clientId: env.GOOGLE_CLIENT_ID,
  clientSecret: env.GOOGLE_CLIENT_SECRET,
  redirectUri: env.GOOGLE_REDIRECT_URI,
});

/** A failure we can explain to the user. Anything else becomes a generic login_failed. */
export class GoogleAuthError extends Error {
  readonly code: LoginError;

  constructor(code: LoginError, message: string) {
    super(message);
    this.name = 'GoogleAuthError';
    this.code = code;
  }
}

export interface AuthorizationRequest {
  url: string;
  /** Random value echoed back by Google, proves the callback belongs to this browser. */
  state: string;
  /** PKCE verifier. Only the S256 challenge derived from it goes to Google. */
  codeVerifier: string;
}

/** Step 1 of the code flow. Pure computation: it makes no network call. */
export async function createAuthorization(): Promise<AuthorizationRequest> {
  const state = randomBytes(32).toString('base64url');
  const { codeVerifier, codeChallenge } = await client.generateCodeVerifierAsync();
  const url = client.generateAuthUrl({
    scope: GOOGLE_SCOPES,
    state,
    code_challenge: codeChallenge,
    code_challenge_method: CodeChallengeMethod.S256,
    prompt: 'select_account',
  });
  return { url, state, codeVerifier };
}

/**
 * Step 2: exchange the code for tokens (real call to Google) and verify the ID token's
 * signature, expiry and audience before trusting anything in it.
 */
export async function fetchGoogleProfile(
  code: string,
  codeVerifier: string,
): Promise<GoogleProfile> {
  const { tokens } = await client.getToken({ code, codeVerifier });
  if (!tokens.id_token) throw new GoogleAuthError('login_failed', 'Google returned no ID token');

  const ticket = await client.verifyIdToken({
    idToken: tokens.id_token,
    audience: env.GOOGLE_CLIENT_ID,
  });
  const payload = ticket.getPayload();
  if (!payload?.sub || !payload.email) {
    throw new GoogleAuthError('login_failed', 'ID token has no subject or email');
  }
  if (!payload.email_verified) {
    throw new GoogleAuthError('unverified_email', 'Google account email is not verified');
  }

  const email = payload.email.toLowerCase();
  return {
    sub: payload.sub,
    email,
    name: payload.name ?? email.split('@')[0] ?? email,
    picture: payload.picture ?? null,
  };
}

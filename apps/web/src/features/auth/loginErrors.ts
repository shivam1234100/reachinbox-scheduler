import { loginErrorSchema, type LoginError } from '@reachinbox/shared';

export const LOGIN_ERROR_MESSAGES: Record<LoginError, string> = {
  access_denied: 'Google sign-in was cancelled.',
  invalid_state: 'Your sign-in session expired. Please try again.',
  unverified_email: 'Your Google account email is not verified.',
  login_failed: 'Google sign-in failed. Please try again.',
};

/** Reads the ?error=<code> the API puts on /login. Unknown values are ignored. */
export function parseLoginError(value: string | null): LoginError | null {
  const parsed = loginErrorSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

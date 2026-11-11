import { z } from 'zod';

/** Lifecycle of one email row (Postgres is the source of truth). */
export const EMAIL_STATUSES = ['scheduled', 'deferred', 'sending', 'sent', 'failed'] as const;
export const emailStatusSchema = z.enum(EMAIL_STATUSES);

/** Every API error uses this body: { error: { code, message, details? } }. */
export const apiErrorSchema = z.object({
  error: z.object({ code: z.string(), message: z.string(), details: z.unknown().optional() }),
});

/** Reasons the Google callback can send the browser back to /login?error=<code>. */
export const LOGIN_ERRORS = [
  'access_denied',
  'invalid_state',
  'unverified_email',
  'login_failed',
] as const;
export const loginErrorSchema = z.enum(LOGIN_ERRORS);

/** `single` sends every email from one sender. `rotate` round-robins across active senders. */
export const SENDER_MODES = ['single', 'rotate'] as const;
export const senderModeSchema = z.enum(SENDER_MODES);

/** Dashboard tabs. Scheduled shows scheduled, deferred and sending. Sent shows sent and failed. */
export const TABS = ['scheduled', 'sent'] as const;
export const tabSchema = z.enum(TABS);

import { z } from 'zod';

/**
 * Lifecycle of one email row (Postgres is the source of truth). `uncertain` means the worker
 * stopped while SMTP was in progress, so nobody knows whether the message was delivered. It is
 * never resent automatically (that could send a duplicate); an operator decides.
 */
export const EMAIL_STATUSES = [
  'scheduled',
  'deferred',
  'sending',
  'sent',
  'failed',
  'uncertain',
] as const;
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

/** `admin` may open the queue dashboard and the metrics; everyone else is a `user`. */
export const USER_ROLES = ['user', 'admin'] as const;
export const userRoleSchema = z.enum(USER_ROLES);

/** What `?slack=` can say when Slack sends the browser back to the app. */
export const SLACK_FLASH = ['connected', 'denied', 'error'] as const;
export const slackFlashSchema = z.enum(SLACK_FLASH);

/** `single` sends every email from one sender. `rotate` round-robins across active senders. */
export const SENDER_MODES = ['single', 'rotate'] as const;
export const senderModeSchema = z.enum(SENDER_MODES);

const MAX_EMAIL_LENGTH = 254;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Pragmatic address check: one @, no spaces, a dot in the domain, at most 254 characters. */
export const isValidEmail = (value: string): boolean =>
  value.length <= MAX_EMAIL_LENGTH && EMAIL_PATTERN.test(value);

export interface NormalisedRecipients {
  /** Trimmed, lowercased, deduplicated and valid, in first-seen order. */
  valid: string[];
  /** How many repeats were dropped. */
  duplicates: number;
  /** Entries that are not email addresses, as originally written. */
  invalid: string[];
}

/** Shared by the API (to validate) and the web app (to preview an uploaded list). */
export function normaliseRecipients(raw: readonly string[]): NormalisedRecipients {
  const seen = new Set<string>();
  const valid: string[] = [];
  const invalid: string[] = [];
  let duplicates = 0;
  for (const item of raw) {
    const email = item.trim().toLowerCase();
    if (!isValidEmail(email)) {
      invalid.push(item);
    } else if (seen.has(email)) {
      duplicates += 1;
    } else {
      seen.add(email);
      valid.push(email);
    }
  }
  return { valid, duplicates, invalid };
}

export interface CampaignLimits {
  /** MAX_RECIPIENTS_PER_CAMPAIGN */
  maxRecipients: number;
  /** MAX_EMAILS_PER_HOUR_PER_SENDER, which is also the ceiling for the form's hourly limit. */
  maxHourlyLimit: number;
}

const MAX_DELAY_SECONDS = 24 * 60 * 60;

/**
 * Body of POST /api/campaigns (spec section 7). The limits come from the server's env config
 * (GET /api/config), so the API and the compose form validate against the same numbers.
 * Parsing normalises the recipients and turns startAt into a Date.
 */
export const createCampaignSchema = (limits: CampaignLimits) =>
  z
    .object({
      subject: z.string().trim().min(1, 'Subject is required').max(255),
      body: z
        .string()
        .max(50_000)
        .refine((value) => value.trim().length > 0, 'Body is required'),
      senderMode: senderModeSchema,
      senderId: z
        .uuid()
        .nullish()
        .transform((value) => value ?? null),
      recipients: z.array(z.string()).min(1, 'At least one recipient is required'),
      startAt: z.iso.datetime({ offset: true }),
      delayBetweenSeconds: z.number().min(0).max(MAX_DELAY_SECONDS),
      hourlyLimit: z.number().int().min(1).max(limits.maxHourlyLimit),
    })
    .superRefine((value, ctx) => {
      if (value.senderMode === 'single' && !value.senderId) {
        ctx.addIssue({
          code: 'custom',
          path: ['senderId'],
          message: 'senderId is required when senderMode is "single"',
        });
      }
      const { valid, invalid } = normaliseRecipients(value.recipients);
      if (invalid.length > 0) {
        ctx.addIssue({
          code: 'custom',
          path: ['recipients'],
          message: `${invalid.length} invalid email address(es), for example: ${invalid.slice(0, 3).join(', ')}`,
        });
      } else if (valid.length > limits.maxRecipients) {
        ctx.addIssue({
          code: 'custom',
          path: ['recipients'],
          message: `At most ${limits.maxRecipients} unique recipients are allowed (got ${valid.length})`,
        });
      }
    })
    .transform((value) => {
      const { valid, duplicates } = normaliseRecipients(value.recipients);
      return {
        ...value,
        // `rotate` ignores any senderId that was sent along.
        senderId: value.senderMode === 'single' ? value.senderId : null,
        recipients: valid,
        duplicatesRemoved: duplicates,
        startAt: new Date(value.startAt),
      };
    });

/** Dashboard tabs. Scheduled shows scheduled, deferred and sending. Sent shows the finished ones. */
export const TABS = ['scheduled', 'sent'] as const;
export const tabSchema = z.enum(TABS);

/** The statuses each tab shows (spec Figure 2). Search and the list endpoints use the same map. */
export const TAB_STATUSES = {
  scheduled: ['scheduled', 'deferred', 'sending'],
  sent: ['sent', 'failed', 'uncertain'],
} as const satisfies Record<(typeof TABS)[number], readonly (typeof EMAIL_STATUSES)[number][]>;

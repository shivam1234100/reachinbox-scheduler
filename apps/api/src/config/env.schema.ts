import { z } from 'zod';

type Source = Record<string, string | undefined>;

/** An unfilled `<placeholder>` copied from .env.example (for example the ngrok domain). */
const PLACEHOLDER = /<[^>]+>/;

const unsetIfPlaceholder = (value: unknown): unknown =>
  typeof value === 'string' && PLACEHOLDER.test(value) ? undefined : value;

const optionalString = z.preprocess(unsetIfPlaceholder, z.string().min(1).optional());
const httpUrl = z.url({ protocol: /^https?$/ });
const optionalHttpUrl = z.preprocess(unsetIfPlaceholder, httpUrl.optional());

/** "a@x.com, B@y.com" → ['a@x.com', 'b@y.com']. Unset or blank → []. */
const emailList = z.preprocess(
  (value) =>
    typeof value === 'string'
      ? value
          .split(',')
          .map((part) => part.trim().toLowerCase())
          .filter(Boolean)
      : [],
  z.array(z.email()),
);

const positiveInt = z.coerce.number().int().min(1);
const nonNegativeInt = z.coerce.number().int().min(0);

/** `openssl rand -base64 32` gives 44 base64 characters that decode to exactly 32 bytes. */
const isAes256Key = (value: string): boolean =>
  /^[A-Za-z0-9+/]{43}=$/.test(value) && Buffer.from(value, 'base64').length === 32;

export const envSchema = z.object({
  // App
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  API_PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  FRONTEND_URL: httpUrl.default('http://localhost:5173'),
  SESSION_SECRET: z
    .string()
    .min(32, 'must be at least 32 characters (generate one with: openssl rand -base64 32)'),
  ENCRYPTION_KEY: z
    .string()
    .refine(isAes256Key, 'must be base64 that decodes to 32 bytes (openssl rand -base64 32)'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).optional(),
  /** Largest JSON body the API accepts. A full 10,000-recipient campaign is well under 1 MB. */
  REQUEST_BODY_LIMIT: z
    .string()
    .regex(/^\d+(kb|mb)$/i, 'must look like 5mb or 512kb')
    .default('5mb'),
  /** Prefix for every application key in Redis (sent markers, rate-limit counters, locks). */
  REDIS_KEY_PREFIX: z
    .string()
    .regex(/^[A-Za-z0-9_-]+$/, 'may only contain letters, digits, - and _')
    .default('ri'),
  /** BullMQ key prefix. Tests use a different one so they never touch the dev queues. */
  QUEUE_PREFIX: z
    .string()
    .regex(/^[A-Za-z0-9_-]+$/, 'may only contain letters, digits, - and _')
    .default('bull'),
  SHUTDOWN_TIMEOUT_MS: positiveInt.default(30_000),
  /**
   * Google accounts that become `admin` when they log in (comma-separated). Admins can open the
   * queue dashboard and the metrics. `npm run users:role` changes roles later.
   */
  ADMIN_EMAILS: emailList,
  /**
   * Optional bearer token for GET /metrics, for a Prometheus scraper. Admins can always open
   * /metrics in the browser; without a token nobody else can.
   */
  METRICS_TOKEN: z.preprocess(
    unsetIfPlaceholder,
    z.string().min(32, 'must be at least 32 characters (openssl rand -hex 32)').optional(),
  ),
  HEALTH_CHECK_TIMEOUT_MS: positiveInt.default(2_000),

  // Infra
  DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
  TEST_DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }).optional(),
  REDIS_URL: z.url({ protocol: /^rediss?$/ }),
  ELASTICSEARCH_URL: httpUrl,
  ES_EMAILS_INDEX: z.string().min(1).default('emails'),
  /** How long one Elasticsearch request may take before it counts as failed (and is retried). */
  ES_REQUEST_TIMEOUT_MS: positiveInt.default(10_000),

  // Google OAuth (R3). Required: Google login is the only way into the app.
  GOOGLE_CLIENT_ID: z.string().min(1),
  GOOGLE_CLIENT_SECRET: z.string().min(1),
  GOOGLE_REDIRECT_URI: httpUrl.default('http://localhost:4000/api/auth/google/callback'),

  // Slack OAuth. Optional: without it the Slack feature reports "not configured".
  SLACK_CLIENT_ID: optionalString,
  SLACK_CLIENT_SECRET: optionalString,
  SLACK_REDIRECT_URI: optionalHttpUrl,
  SLACK_SCOPES: z.string().min(1).default('incoming-webhook'),

  // Scheduler / throughput
  WORKER_CONCURRENCY: positiveInt.default(5),
  MIN_DELAY_BETWEEN_SENDS_MS: nonNegativeInt.default(2_000),
  MAX_EMAILS_PER_HOUR_PER_SENDER: positiveInt.default(200),
  RATE_LIMIT_WINDOW_SECONDS: positiveInt.default(3_600),
  /** How far ahead (in windows) a deferred email may be planned before it simply retries later. */
  RATE_LIMIT_MAX_LOOKAHEAD_WINDOWS: positiveInt.default(720),
  /**
   * The longest one SMTP exchange may stay silent before it is abandoned. It also bounds how long
   * a sender's send turn is held, so a hung connection cannot block that sender for long.
   */
  SMTP_SOCKET_TIMEOUT_MS: positiveInt.default(30_000),
  EMAIL_JOB_ATTEMPTS: positiveInt.default(3),
  EMAIL_JOB_BACKOFF_MS: nonNegativeInt.default(5_000),
  MAX_RECIPIENTS_PER_CAMPAIGN: positiveInt.default(10_000),
  // Slack alert delivery (the notifications queue): attempts and exponential backoff
  NOTIFICATION_JOB_ATTEMPTS: positiveInt.default(5),
  NOTIFICATION_JOB_BACKOFF_MS: nonNegativeInt.default(5_000),

  // Search: the search-index queue keeps Elasticsearch in sync, and GET /api/emails/search reads it.
  // Retries back off exponentially up to the cap, so a long Elasticsearch outage still catches up.
  SEARCH_JOB_ATTEMPTS: positiveInt.default(50),
  SEARCH_JOB_BACKOFF_MS: positiveInt.default(2_000),
  SEARCH_JOB_BACKOFF_MAX_MS: positiveInt.default(60_000),
  SEARCH_WORKER_CONCURRENCY: positiveInt.default(2),
  SEARCH_DEFAULT_PAGE_SIZE: positiveInt.default(20),
  SEARCH_MAX_PAGE_SIZE: positiveInt.default(100),
  SEARCH_MAX_QUERY_LENGTH: positiveInt.default(200),
  /** page x size may not pass this. It is Elasticsearch's own default index.max_result_window. */
  SEARCH_MAX_RESULTS: positiveInt.default(10_000),

  // The Scheduled and Sent lists (cursor paging)
  LIST_DEFAULT_PAGE_SIZE: positiveInt.default(25),
  LIST_MAX_PAGE_SIZE: positiveInt.default(100),

  // Recovery and monitoring. The worker runs a maintenance sweep on this interval as a chain of
  // BullMQ delayed jobs (no cron): it relays the outbox, re-checks every pending email against
  // the queue, and raises an operational alert when something is stuck.
  MAINTENANCE_INTERVAL_SECONDS: positiveInt.default(300),
  /** An email this many minutes past its time without being sent counts as stuck (alert + metric). */
  STUCK_EMAIL_MINUTES: positiveInt.default(10),

  // Bull Board
  BULL_BOARD_PATH: z
    .string()
    .regex(/^\/[A-Za-z0-9/_-]*$/, 'must be an absolute path such as /admin/queues')
    .default('/admin/queues'),
});

export type Env = z.infer<typeof envSchema>;

export interface SlackConfig {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  scopes: string;
}

/**
 * Slack is configured only when all three values are present. An unfilled placeholder in the
 * redirect URL counts as absent, so a fresh checkout shows "not configured" instead of crashing.
 */
export function slackConfigFrom(env: Env): SlackConfig | null {
  if (!env.SLACK_CLIENT_ID || !env.SLACK_CLIENT_SECRET || !env.SLACK_REDIRECT_URI) return null;
  return {
    clientId: env.SLACK_CLIENT_ID,
    clientSecret: env.SLACK_CLIENT_SECRET,
    redirectUri: env.SLACK_REDIRECT_URI,
    scopes: env.SLACK_SCOPES,
  };
}

/** Thrown when the environment is invalid. The message names variables, never their values. */
export class EnvError extends Error {
  readonly problems: string[];

  constructor(problems: string[]) {
    super(`Invalid environment configuration:\n${problems.map((p) => `  - ${p}`).join('\n')}`);
    this.name = 'EnvError';
    this.problems = problems;
  }
}

/** Blank values (`FOO=`) count as unset, so a half-filled .env behaves like a missing variable. */
function normalise(source: Source): Source {
  return Object.fromEntries(
    Object.entries(source).map(([key, value]) => [
      key,
      value === undefined || value.trim() === '' ? undefined : value,
    ]),
  );
}

export function parseEnv(source: Source): Env {
  const input = normalise(source);
  const result = envSchema.safeParse(input);
  if (result.success) return result.data;

  const problems = result.error.issues.map((issue) => {
    const key = String(issue.path[0] ?? '(root)');
    const reason = input[key] === undefined ? 'is required but missing' : issue.message;
    return `${key}: ${reason}`;
  });
  throw new EnvError(problems);
}

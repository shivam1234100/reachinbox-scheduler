import { EMAIL_STATUSES, SENDER_MODES, USER_ROLES } from '@reachinbox/shared';
import {
  bigserial,
  boolean,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';

/**
 * Postgres is the source of truth for email state (spec section 6). All timestamps are
 * timestamptz stored in UTC, and UUID primary keys use gen_random_uuid().
 */

const timestamptz = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });
const createdAt = () => timestamptz('created_at').notNull().defaultNow();

export const senderModeEnum = pgEnum('sender_mode', SENDER_MODES);
export const emailStatusEnum = pgEnum('email_status', EMAIL_STATUSES);
export const slackStatusEnum = pgEnum('slack_status', ['active', 'revoked']);
export const userRoleEnum = pgEnum('user_role', USER_ROLES);

export const users = pgTable('users', {
  id: uuid('id').primaryKey().defaultRandom(),
  googleSub: text('google_sub').notNull().unique(),
  email: text('email').notNull(),
  name: text('name').notNull(),
  avatarUrl: text('avatar_url'),
  /** `admin` can open Bull Board and the metrics. Set by ADMIN_EMAILS or `npm run users:role`. */
  role: userRoleEnum('role').notNull().default('user'),
  createdAt: createdAt(),
  lastLoginAt: timestamptz('last_login_at'),
});

/**
 * One row per login. The session cookie carries this id, and every request checks that the row
 * is still live, so logging out (or "log out everywhere") ends a session at once instead of
 * waiting for the JWT to expire.
 */
export const sessions = pgTable(
  'sessions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    createdAt: createdAt(),
    expiresAt: timestamptz('expires_at').notNull(),
    revokedAt: timestamptz('revoked_at'),
    /** Shown nowhere yet; kept so a future "active sessions" list can tell devices apart. */
    userAgent: text('user_agent'),
  },
  (t) => [index('sessions_user_idx').on(t.userId)],
);

export const senders = pgTable('senders', {
  id: uuid('id').primaryKey().defaultRandom(),
  label: text('label').notNull(),
  email: text('email').notNull().unique(),
  smtpHost: text('smtp_host').notNull(),
  smtpPort: integer('smtp_port').notNull(),
  smtpSecure: boolean('smtp_secure').notNull().default(false),
  smtpUser: text('smtp_user').notNull(),
  /** AES-256-GCM ciphertext, never the plain password. */
  smtpPassEnc: text('smtp_pass_enc').notNull(),
  isActive: boolean('is_active').notNull().default(true),
  createdAt: createdAt(),
});

export const campaigns = pgTable(
  'campaigns',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    subject: text('subject').notNull(),
    /** The email body lives on the campaign only. Each email row points back here. */
    body: text('body').notNull(),
    senderMode: senderModeEnum('sender_mode').notNull(),
    senderId: uuid('sender_id').references(() => senders.id),
    startAt: timestamptz('start_at').notNull(),
    delayBetweenMs: integer('delay_between_ms').notNull(),
    hourlyLimit: integer('hourly_limit').notNull(),
    totalRecipients: integer('total_recipients').notNull(),
    idempotencyKey: text('idempotency_key'),
    createdAt: createdAt(),
  },
  // Postgres treats NULLs as distinct, so campaigns without a key never collide.
  (t) => [unique('campaigns_user_idempotency_key_uq').on(t.userId, t.idempotencyKey)],
);

export const emails = pgTable(
  'emails',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    campaignId: uuid('campaign_id')
      .notNull()
      .references(() => campaigns.id, { onDelete: 'cascade' }),
    /** Denormalised from the campaign so list and search queries need no join. */
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    senderId: uuid('sender_id')
      .notNull()
      .references(() => senders.id),
    recipient: text('recipient').notNull(),
    /** Denormalised from the campaign. */
    subject: text('subject').notNull(),
    status: emailStatusEnum('status').notNull().default('scheduled'),
    /** Current planned time. Updated when the email is deferred to a later window. */
    scheduledAt: timestamptz('scheduled_at').notNull(),
    originalScheduledAt: timestamptz('original_scheduled_at').notNull(),
    sentAt: timestamptz('sent_at'),
    attempts: integer('attempts').notNull().default(0),
    lastError: text('last_error'),
    /** BullMQ job id, always `email-<uuid>`. Unique so one email can never own two jobs. */
    jobId: text('job_id').notNull().unique(),
    messageId: text('message_id'),
    previewUrl: text('preview_url'),
    claimToken: text('claim_token'),
    claimedAt: timestamptz('claimed_at'),
    /**
     * Set just before the SMTP call and cleared when the attempt ends. A row found in `sending`
     * with this set and no sent marker was interrupted mid-send: its outcome is unknown.
     */
    sendStartedAt: timestamptz('send_started_at'),
    createdAt: createdAt(),
    updatedAt: timestamptz('updated_at').notNull().defaultNow(),
  },
  (t) => [
    unique('emails_campaign_recipient_uq').on(t.campaignId, t.recipient),
    index('emails_user_status_scheduled_idx').on(t.userId, t.status, t.scheduledAt),
    index('emails_user_sent_at_idx').on(t.userId, t.sentAt.desc()),
    // Boot reconciliation scans by status and time.
    index('emails_status_scheduled_idx').on(t.status, t.scheduledAt),
  ],
);

/** Append-only proof of every SMTP acceptance. `npm run check:duplicates` reads this. */
export const sendLog = pgTable(
  'send_log',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    emailId: uuid('email_id')
      .notNull()
      .references(() => emails.id, { onDelete: 'cascade' }),
    senderId: uuid('sender_id').notNull(),
    messageId: text('message_id'),
    smtpResponse: text('smtp_response'),
    createdAt: createdAt(),
  },
  (t) => [index('send_log_email_id_idx').on(t.emailId)],
);

export const slackConnections = pgTable('slack_connections', {
  id: uuid('id').primaryKey().defaultRandom(),
  userId: uuid('user_id')
    .notNull()
    .unique()
    .references(() => users.id, { onDelete: 'cascade' }),
  teamId: text('team_id').notNull(),
  teamName: text('team_name').notNull(),
  channel: text('channel').notNull(),
  channelId: text('channel_id').notNull(),
  /** AES-256-GCM ciphertext. */
  webhookUrlEnc: text('webhook_url_enc').notNull(),
  /** AES-256-GCM ciphertext. */
  accessTokenEnc: text('access_token_enc').notNull(),
  scope: text('scope').notNull(),
  status: slackStatusEnum('status').notNull().default('active'),
  connectedAt: timestamptz('connected_at').notNull().defaultNow(),
  updatedAt: timestamptz('updated_at').notNull().defaultNow(),
});

/** Optional, but useful in the demo: what was sent to Slack and whether it was delivered. */
export const notificationLog = pgTable('notification_log', {
  id: bigserial('id', { mode: 'number' }).primaryKey(),
  userId: uuid('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  type: text('type').notNull(),
  windowKey: text('window_key').notNull(),
  payload: jsonb('payload'),
  delivered: boolean('delivered').notNull().default(false),
  error: text('error'),
  createdAt: createdAt(),
});

/**
 * Transactional outbox. Work that must happen after a commit (queueing a campaign's jobs) is
 * written in the SAME transaction as the data, so it can never be lost: the API relays it right
 * after the commit, and the worker's maintenance sweep relays anything that is still pending.
 */
export const outbox = pgTable(
  'outbox',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    kind: text('kind').notNull(),
    payload: jsonb('payload').notNull(),
    createdAt: createdAt(),
    processedAt: timestamptz('processed_at'),
    attempts: integer('attempts').notNull().default(0),
    lastError: text('last_error'),
  },
  (t) => [
    index('outbox_pending_idx')
      .on(t.createdAt)
      .where(sql`${t.processedAt} is null`),
  ],
);

export type User = typeof users.$inferSelect;
export type NewUser = typeof users.$inferInsert;
export type Sender = typeof senders.$inferSelect;
export type Campaign = typeof campaigns.$inferSelect;
export type Email = typeof emails.$inferSelect;
export type SlackConnection = typeof slackConnections.$inferSelect;
export type NotificationLogRow = typeof notificationLog.$inferSelect;
export type Session = typeof sessions.$inferSelect;
export type OutboxRow = typeof outbox.$inferSelect;

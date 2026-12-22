import type { z } from 'zod';
import type {
  EMAIL_STATUSES,
  LOGIN_ERRORS,
  SENDER_MODES,
  SLACK_FLASH,
  TABS,
  USER_ROLES,
  createCampaignSchema,
} from './schemas.js';

export type LoginError = (typeof LOGIN_ERRORS)[number];
export type SlackFlash = (typeof SLACK_FLASH)[number];

/** Response of GET /api/integrations/slack. */
export interface SlackStatus {
  /** False when the server has no Slack app credentials, so the UI shows "not configured". */
  configured: boolean;
  connected: boolean;
  teamName: string | null;
  channel: string | null;
  connectedAt: string | null;
}
export type EmailStatus = (typeof EMAIL_STATUSES)[number];
export type SenderMode = (typeof SENDER_MODES)[number];
export type Tab = (typeof TABS)[number];
export type UserRole = (typeof USER_ROLES)[number];

/** What the client sends to POST /api/campaigns (before the server normalises it). */
export type CreateCampaignRequest = z.input<ReturnType<typeof createCampaignSchema>>;

export interface CreateCampaignResponse {
  campaignId: string;
  totalScheduled: number;
  /** Repeats dropped from the list. `null` when an Idempotency-Key replay returns an old campaign. */
  duplicatesRemoved: number | null;
  firstScheduledAt: string;
  lastScheduledAt: string;
}

/** Response of GET /api/config: the limits the compose form must respect. */
export interface ConfigResponse {
  maxEmailsPerHour: number;
  minDelayBetweenSendsMs: number;
  maxRecipients: number;
  /** Where Bull Board lives on the API (BULL_BOARD_PATH), for the "Queue dashboard" link. */
  bullBoardPath: string;
}

/** A sender as shown to clients. Never includes SMTP credentials. */
export interface SenderSummary {
  id: string;
  label: string;
  email: string;
}

export interface CampaignSummary {
  id: string;
  subject: string;
  senderMode: SenderMode;
  senderId: string | null;
  startAt: string;
  delayBetweenMs: number;
  hourlyLimit: number;
  totalRecipients: number;
  createdAt: string;
  counts: Record<EmailStatus, number>;
}

/** Response of GET /api/auth/me. */
export interface MeResponse {
  id: string;
  name: string;
  email: string;
  avatarUrl: string | null;
  /** Only admins see the queue dashboard link. */
  role: UserRole;
}

export interface EmailRow {
  id: string;
  campaignId: string;
  recipient: string;
  subject: string;
  senderEmail: string;
  status: EmailStatus;
  scheduledAt: string;
  originalScheduledAt: string;
  sentAt: string | null;
  lastError: string | null;
  previewUrl: string | null;
  /** When the row last changed. A failed email has no `sentAt`, so this is when it failed. */
  updatedAt: string;
  /** The first words of the body on one line, for the list ("subject - preview"). */
  bodyPreview: string;
}

/** `GET /api/emails/counts`. The Scheduled tab shows scheduled + deferred + sending. */
export interface EmailCounts {
  scheduled: number;
  sent: number;
  failed: number;
  /** Delivery outcome unknown (shown in the Sent tab, waiting for an operator). */
  uncertain: number;
}

export type TimelineKind = 'scheduled' | 'deferred' | 'sending' | 'sent' | 'failed' | 'uncertain';

/** One step in an email's life, rebuilt from the row (there is no event table). */
export interface TimelineEvent {
  kind: TimelineKind;
  /** When it happened (or, for `scheduled`, when the send was planned for). */
  at: string;
  /** `deferred` only: the time it was planned for before the hourly limit moved it. */
  from?: string;
  /** `failed` and `uncertain` only: what went wrong. */
  detail?: string;
}

/** `GET /api/emails/:id`. */
export interface EmailDetail extends EmailRow {
  body: string;
  attempts: number;
  senderLabel: string;
  createdAt: string;
  timeline: TimelineEvent[];
}

/**
 * Matched text from a search, as HTML: the text is escaped and each match is wrapped in
 * `<mark>…</mark>`, so it is safe to render as HTML. A field is absent when it did not match.
 */
export interface SearchHighlights {
  recipient?: string;
  subject?: string;
  body?: string;
}

export interface SearchHit extends EmailRow {
  highlights: SearchHighlights;
}

/** GET /api/emails/search. Pages start at 1. */
export interface SearchResponse {
  items: SearchHit[];
  total: number;
  page: number;
  size: number;
  totalPages: number;
}

export interface Paginated<T> {
  items: T[];
  nextCursor: string | null;
}

export interface ApiError {
  error: { code: string; message: string; details?: unknown };
}

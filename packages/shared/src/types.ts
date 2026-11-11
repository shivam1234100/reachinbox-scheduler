import type { z } from 'zod';
import type {
  EMAIL_STATUSES,
  LOGIN_ERRORS,
  SENDER_MODES,
  SLACK_FLASH,
  TABS,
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
}

export interface Paginated<T> {
  items: T[];
  nextCursor: string | null;
}

export interface ApiError {
  error: { code: string; message: string; details?: unknown };
}

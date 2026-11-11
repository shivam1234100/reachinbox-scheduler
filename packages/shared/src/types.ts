import type { EMAIL_STATUSES, LOGIN_ERRORS, SENDER_MODES, TABS } from './schemas.js';

export type LoginError = (typeof LOGIN_ERRORS)[number];
export type EmailStatus = (typeof EMAIL_STATUSES)[number];
export type SenderMode = (typeof SENDER_MODES)[number];
export type Tab = (typeof TABS)[number];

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

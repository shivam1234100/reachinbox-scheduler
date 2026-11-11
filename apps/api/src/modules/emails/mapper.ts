import type { EmailRow } from '@reachinbox/shared';
import type { Email } from '../../db/schema.js';

/** An email row plus the two values that come from joins, as the list queries return it. */
export interface EmailRowSource {
  email: Email;
  senderEmail: string;
  bodyPreview: string;
}

/** The row the web app shows. No body, claim details or message ids. */
export function toEmailRow({ email, senderEmail, bodyPreview }: EmailRowSource): EmailRow {
  return {
    id: email.id,
    campaignId: email.campaignId,
    recipient: email.recipient,
    subject: email.subject,
    senderEmail,
    status: email.status,
    scheduledAt: email.scheduledAt.toISOString(),
    originalScheduledAt: email.originalScheduledAt.toISOString(),
    sentAt: email.sentAt?.toISOString() ?? null,
    lastError: email.lastError,
    previewUrl: email.previewUrl,
    updatedAt: email.updatedAt.toISOString(),
    bodyPreview,
  };
}

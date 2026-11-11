import { and, eq, inArray, lt, notInArray, or, sql } from 'drizzle-orm';
import { db } from '../../db/client.js';
import { campaigns, emails, sendLog, senders, type Email, type Sender } from '../../db/schema.js';

/**
 * A claim on a row in `sending` older than this is treated as abandoned (its worker died).
 * Spec section 8.1 step D.
 */
export const STALE_CLAIM_MS = 2 * 60 * 1000;

const MAX_ERROR_LENGTH = 1000;

export interface EmailForSend {
  email: Email;
  /** The body lives on the campaign only. */
  body: string;
  /** The hourly limit chosen when the campaign was scheduled. */
  hourlyLimit: number;
  sender: Sender;
}

/** Everything the worker needs to send one email, in a single query. */
export async function getEmailForSend(emailId: string): Promise<EmailForSend | undefined> {
  const [row] = await db
    .select({
      email: emails,
      body: campaigns.body,
      hourlyLimit: campaigns.hourlyLimit,
      sender: senders,
    })
    .from(emails)
    .innerJoin(campaigns, eq(emails.campaignId, campaigns.id))
    .innerJoin(senders, eq(emails.senderId, senders.id))
    .where(eq(emails.id, emailId))
    .limit(1);
  return row;
}

/**
 * Exactly one worker can win this (spec 8.1 step D). A conditional UPDATE is the whole lock:
 * the row must still be waiting, or be `sending` with a claim old enough to be abandoned.
 */
export async function claimForSending(emailId: string, claimToken: string): Promise<boolean> {
  const claimed = await db
    .update(emails)
    .set({
      status: 'sending',
      attempts: sql`${emails.attempts} + 1`,
      claimToken,
      claimedAt: sql`now()`,
      updatedAt: sql`now()`,
    })
    .where(
      and(
        eq(emails.id, emailId),
        or(
          inArray(emails.status, ['scheduled', 'deferred']),
          and(
            eq(emails.status, 'sending'),
            lt(emails.claimedAt, sql`now() - ${STALE_CLAIM_MS} * interval '1 millisecond'`),
          ),
        ),
      ),
    )
    .returning({ id: emails.id });
  return claimed.length === 1;
}

export interface SentDetails {
  messageId: string;
  previewUrl: string | null;
  response: string | null;
}

/**
 * Marks the email sent and appends the send_log row in ONE transaction. If the email is
 * already terminal nothing changes, so recovering the same email twice never writes a second
 * send_log row. Returns whether this call did the finalizing.
 */
export async function finalizeSent(
  email: Pick<Email, 'id' | 'senderId'>,
  details: SentDetails,
): Promise<boolean> {
  return db.transaction(async (tx) => {
    const updated = await tx
      .update(emails)
      .set({
        status: 'sent',
        sentAt: sql`now()`,
        messageId: details.messageId,
        previewUrl: details.previewUrl,
        lastError: null,
        updatedAt: sql`now()`,
      })
      .where(and(eq(emails.id, email.id), notInArray(emails.status, ['sent', 'failed'])))
      .returning({ id: emails.id });
    if (updated.length === 0) return false;

    await tx.insert(sendLog).values({
      emailId: email.id,
      senderId: email.senderId,
      messageId: details.messageId,
      smtpResponse: details.response,
    });
    return true;
  });
}

/**
 * The hourly window is full, so the email moves to a later window and its planned time changes
 * (the UI shows the new time). `original_scheduled_at` is kept so the move stays visible.
 *
 * A row left in `sending` by a worker that died (a claim older than STALE_CLAIM_MS) can be moved
 * too: nobody is sending it, and leaving it as `sending` would show the wrong status and time.
 */
export async function markDeferred(emailId: string, runAt: Date): Promise<void> {
  await db
    .update(emails)
    .set({ status: 'deferred', scheduledAt: runAt, updatedAt: sql`now()` })
    .where(
      and(
        eq(emails.id, emailId),
        or(
          inArray(emails.status, ['scheduled', 'deferred']),
          and(
            eq(emails.status, 'sending'),
            lt(emails.claimedAt, sql`now() - ${STALE_CLAIM_MS} * interval '1 millisecond'`),
          ),
        ),
      ),
    );
}

/** After a failed send: `failed` for good, or back to `scheduled` while BullMQ will retry. */
export async function markAttemptFailed(
  emailId: string,
  message: string,
  final: boolean,
): Promise<void> {
  await db
    .update(emails)
    .set({
      status: final ? 'failed' : 'scheduled',
      lastError: message.slice(0, MAX_ERROR_LENGTH),
      updatedAt: sql`now()`,
    })
    .where(and(eq(emails.id, emailId), eq(emails.status, 'sending')));
}

import { and, eq, sql } from 'drizzle-orm';
import { db } from '../../db/client.js';
import { emails, sendLog } from '../../db/schema.js';
import { getEmailQueue, enqueueEmails } from '../../queues/emailQueue.js';

export type Resolution = 'sent' | 'failed' | 'resend';

export type ResolveResult =
  | { ok: true; status: 'sent' | 'failed' | 'scheduled' }
  | { ok: false; reason: 'not-found' | 'not-uncertain'; status?: string };

/**
 * An operator's decision about an email whose delivery outcome was unknown (status `uncertain`).
 *   sent    the recipient got it: record it as sent (one send_log row, so duplicates stay visible)
 *   failed  it never arrived and should not be retried
 *   resend  it never arrived: send it again now. The Message-ID stays the same
 *           (<email-id@reachinbox.local>), so a receiving server that did get the first copy
 *           can still recognise the second one as the same message.
 * Only an `uncertain` row changes, so running this twice, or racing a late finalize, is safe.
 */
export async function resolveUncertain(
  emailId: string,
  as: Resolution,
  now: Date = new Date(),
): Promise<ResolveResult> {
  const [row] = await db.select().from(emails).where(eq(emails.id, emailId)).limit(1);
  if (!row) return { ok: false, reason: 'not-found' };
  if (row.status !== 'uncertain') return { ok: false, reason: 'not-uncertain', status: row.status };
  const isUncertain = and(eq(emails.id, emailId), eq(emails.status, 'uncertain'));

  if (as === 'sent') {
    const done = await db.transaction(async (tx) => {
      const messageId = `<${row.id}@reachinbox.local>`;
      const updated = await tx
        .update(emails)
        .set({
          status: 'sent',
          sentAt: row.sendStartedAt ?? now,
          messageId,
          lastError: null,
          sendStartedAt: null,
          updatedAt: sql`now()`,
        })
        .where(isUncertain)
        .returning({ id: emails.id });
      if (updated.length === 0) return false;
      await tx.insert(sendLog).values({
        emailId: row.id,
        senderId: row.senderId,
        messageId,
        smtpResponse: 'confirmed as delivered by an operator',
      });
      return true;
    });
    return done ? { ok: true, status: 'sent' } : { ok: false, reason: 'not-uncertain' };
  }

  if (as === 'failed') {
    const updated = await db
      .update(emails)
      .set({
        status: 'failed',
        lastError: `Marked as not delivered by an operator. ${row.lastError ?? ''}`.trim(),
        sendStartedAt: null,
        updatedAt: sql`now()`,
      })
      .where(isUncertain)
      .returning({ id: emails.id });
    return updated.length ? { ok: true, status: 'failed' } : { ok: false, reason: 'not-uncertain' };
  }

  const updated = await db
    .update(emails)
    .set({
      status: 'scheduled',
      scheduledAt: now,
      claimToken: null,
      claimedAt: null,
      sendStartedAt: null,
      lastError: null,
      updatedAt: sql`now()`,
    })
    .where(isUncertain)
    .returning({ id: emails.id });
  if (updated.length === 0) return { ok: false, reason: 'not-uncertain' };

  // The old job ended as failed; it would block re-adding the same job id.
  const old = await getEmailQueue().getJob(row.jobId);
  if (old) await old.remove();
  await enqueueEmails([{ emailId: row.id, jobId: row.jobId, scheduledAt: now }], now.getTime());
  return { ok: true, status: 'scheduled' };
}

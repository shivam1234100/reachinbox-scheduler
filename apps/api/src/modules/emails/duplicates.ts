import { count, gt, sql } from 'drizzle-orm';
import { db } from '../../db/client.js';
import { sendLog } from '../../db/schema.js';

export interface DuplicateSend {
  emailId: string;
  sends: number;
}

/**
 * send_log is append-only and gets one row per SMTP acceptance, written in the same transaction
 * that marks the email sent. So an email_id with more than one row means it was accepted by SMTP
 * more than once: a duplicate.
 */
export async function findDuplicateSends(): Promise<DuplicateSend[]> {
  const rows = await db
    .select({ emailId: sendLog.emailId, sends: count() })
    .from(sendLog)
    .groupBy(sendLog.emailId)
    .having(gt(count(), 1))
    .orderBy(sql`count(*) desc`);
  return rows;
}

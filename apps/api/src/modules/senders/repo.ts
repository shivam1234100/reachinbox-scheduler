import type { SenderSummary } from '@reachinbox/shared';
import { and, asc, count, eq } from 'drizzle-orm';
import { db } from '../../db/client.js';
import { senders, type Sender } from '../../db/schema.js';
import { encrypt } from '../../lib/crypto.js';

/** Active senders in a stable order, so `rotate` assigns the same way every time. */
export async function listActiveSenders(): Promise<Sender[]> {
  return db
    .select()
    .from(senders)
    .where(eq(senders.isActive, true))
    .orderBy(asc(senders.createdAt), asc(senders.id));
}

export async function findActiveSender(id: string): Promise<Sender | undefined> {
  const [row] = await db
    .select()
    .from(senders)
    .where(and(eq(senders.id, id), eq(senders.isActive, true)))
    .limit(1);
  return row;
}

export async function countSenders(): Promise<number> {
  const [row] = await db.select({ total: count() }).from(senders);
  return row?.total ?? 0;
}

export interface NewSenderInput {
  label: string;
  email: string;
  smtpHost: string;
  smtpPort: number;
  smtpSecure: boolean;
  smtpUser: string;
  /** Plain text. It is encrypted before it is stored and never returned. */
  password: string;
}

export async function insertSender(input: NewSenderInput): Promise<Sender> {
  const { password, ...rest } = input;
  const [row] = await db
    .insert(senders)
    .values({ ...rest, smtpPassEnc: encrypt(password) })
    .returning();
  if (!row) throw new Error('insert returned no row');
  return row;
}

/** No SMTP credentials, ever. */
export const toSenderSummary = (sender: Sender): SenderSummary => ({
  id: sender.id,
  label: sender.label,
  email: sender.email,
});

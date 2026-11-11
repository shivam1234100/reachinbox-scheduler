import type { EmailStatus } from '@reachinbox/shared';
import { asc, eq, gt, inArray } from 'drizzle-orm';
import { db } from '../../db/client.js';
import { campaigns, emails, senders, type Email } from '../../db/schema.js';

/** One Elasticsearch document: the searchable face of an email row. */
export interface EmailDocument {
  id: string;
  userId: string;
  campaignId: string;
  recipient: string;
  subject: string;
  body: string;
  senderEmail: string;
  status: EmailStatus;
  scheduledAt: string;
  sentAt: string | null;
  createdAt: string;
  updatedAt: string;
}

const columns = {
  id: emails.id,
  userId: emails.userId,
  campaignId: emails.campaignId,
  recipient: emails.recipient,
  subject: emails.subject,
  body: campaigns.body,
  senderEmail: senders.email,
  status: emails.status,
  scheduledAt: emails.scheduledAt,
  sentAt: emails.sentAt,
  createdAt: emails.createdAt,
  updatedAt: emails.updatedAt,
};

type Row = Pick<
  Email,
  | 'id'
  | 'userId'
  | 'campaignId'
  | 'recipient'
  | 'subject'
  | 'status'
  | 'scheduledAt'
  | 'sentAt'
  | 'createdAt'
  | 'updatedAt'
> & { body: string; senderEmail: string };

function toDocument(row: Row): EmailDocument {
  return {
    ...row,
    scheduledAt: row.scheduledAt.toISOString(),
    sentAt: row.sentAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/** The current state of these emails in Postgres. Ids with no row (deleted) are simply absent. */
export async function loadDocuments(emailIds: readonly string[]): Promise<EmailDocument[]> {
  if (emailIds.length === 0) return [];
  const rows = await db
    .select(columns)
    .from(emails)
    .innerJoin(campaigns, eq(emails.campaignId, campaigns.id))
    .innerJoin(senders, eq(emails.senderId, senders.id))
    .where(inArray(emails.id, [...emailIds]));
  return rows.map(toDocument);
}

/** Every email, in id order, in batches (keyset paging, so memory stays flat for any table size). */
export async function* iterateDocuments(batchSize: number): AsyncGenerator<EmailDocument[]> {
  let after: string | undefined;
  for (;;) {
    const rows = await db
      .select(columns)
      .from(emails)
      .innerJoin(campaigns, eq(emails.campaignId, campaigns.id))
      .innerJoin(senders, eq(emails.senderId, senders.id))
      .where(after ? gt(emails.id, after) : undefined)
      .orderBy(asc(emails.id))
      .limit(batchSize);
    if (rows.length === 0) return;
    yield rows.map(toDocument);
    after = rows[rows.length - 1]!.id;
  }
}

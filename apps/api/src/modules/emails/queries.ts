import type { EmailCounts, EmailDetail, EmailRow, Tab, TimelineEvent } from '@reachinbox/shared';
import { TAB_STATUSES } from '@reachinbox/shared';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { db } from '../../db/client.js';
import { campaigns, emails, senders, type Email } from '../../db/schema.js';
import { AppError, validationError } from '../../lib/errors.js';
import { toEmailRow } from './mapper.js';

/** Characters of the body shown after the subject in the list. */
const PREVIEW_LENGTH = 160;

/** The body on one line (all whitespace collapsed), cut short. Done in SQL so the list never loads full bodies. */
export const bodyPreviewSql = sql<string>`left(regexp_replace(${campaigns.body}, '\\s+', ' ', 'g'), ${PREVIEW_LENGTH})`;

/** The columns every list-style query selects, so the list and the search return the same rows. */
export const emailRowColumns = {
  email: emails,
  senderEmail: senders.email,
  bodyPreview: bodyPreviewSql,
};

/**
 * The time a row is sorted by within its tab. Scheduled: when it is due. Sent: when it went out,
 * or (for a failed email, which has no sent time) when it failed.
 */
const sortKey = (tab: Tab) =>
  tab === 'scheduled'
    ? sql`${emails.scheduledAt}`
    : sql`coalesce(${emails.sentAt}, ${emails.updatedAt})`;

// ---- cursor -------------------------------------------------------------------------------------

interface Cursor {
  /** The sort key as text with full microsecond precision: a JS Date would round it to milliseconds. */
  k: string;
  id: string;
}

const CURSOR_KEY = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const encodeCursor = (cursor: Cursor): string =>
  Buffer.from(JSON.stringify(cursor)).toString('base64url');

export function decodeCursor(raw: string): Cursor {
  try {
    const parsed = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')) as Partial<Cursor>;
    if (
      typeof parsed.k === 'string' &&
      CURSOR_KEY.test(parsed.k) &&
      typeof parsed.id === 'string' &&
      UUID.test(parsed.id)
    ) {
      return { k: parsed.k, id: parsed.id };
    }
  } catch {
    // fall through to the error below
  }
  throw validationError([{ path: ['cursor'], message: 'Invalid cursor' }], 'Invalid cursor');
}

// ---- list ---------------------------------------------------------------------------------------

export interface ListParams {
  userId: string;
  tab: Tab;
  cursor?: string;
  limit: number;
}

export interface EmailPage {
  items: EmailRow[];
  nextCursor: string | null;
}

/**
 * Keyset-paginated list (spec section 15). Scheduled: due time ascending. Sent: sent time
 * descending. The id is a tie-breaker, so rows with the same time never repeat or vanish between
 * pages, and a row inserted while someone scrolls cannot shift the pages (as OFFSET would).
 */
export async function listEmails({ userId, tab, cursor, limit }: ListParams): Promise<EmailPage> {
  const key = sortKey(tab);
  const ascending = tab === 'scheduled';
  const after = cursor ? decodeCursor(cursor) : undefined;
  const position = after
    ? ascending
      ? sql`(${key}, ${emails.id}) > (${after.k}::timestamptz, ${after.id}::uuid)`
      : sql`(${key}, ${emails.id}) < (${after.k}::timestamptz, ${after.id}::uuid)`
    : undefined;

  const rows = await db
    .select({
      ...emailRowColumns,
      cursorKey: sql<string>`to_char(${key} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`,
    })
    .from(emails)
    .innerJoin(senders, eq(emails.senderId, senders.id))
    .innerJoin(campaigns, eq(emails.campaignId, campaigns.id))
    .where(and(eq(emails.userId, userId), inArray(emails.status, [...TAB_STATUSES[tab]]), position))
    .orderBy(ascending ? sql`${key} asc, ${emails.id} asc` : sql`${key} desc, ${emails.id} desc`)
    .limit(limit + 1); // one extra row tells us whether there is a next page

  const page = rows.slice(0, limit);
  const last = page[page.length - 1];
  return {
    items: page.map(toEmailRow),
    nextCursor:
      rows.length > limit && last ? encodeCursor({ k: last.cursorKey, id: last.email.id }) : null,
  };
}

// ---- counts -------------------------------------------------------------------------------------

/** Everything the sidebar badges need, in one query. */
export async function countEmails(userId: string): Promise<EmailCounts> {
  const grouped = await db
    .select({ status: emails.status, total: sql<number>`count(*)::int` })
    .from(emails)
    .where(eq(emails.userId, userId))
    .groupBy(emails.status);
  const by = new Map(grouped.map((g) => [g.status, g.total]));
  const sum = (statuses: readonly string[]) =>
    statuses.reduce((total, status) => total + (by.get(status as Email['status']) ?? 0), 0);
  return {
    scheduled: sum(TAB_STATUSES.scheduled),
    sent: by.get('sent') ?? 0,
    failed: by.get('failed') ?? 0,
    uncertain: by.get('uncertain') ?? 0,
  };
}

// ---- detail -------------------------------------------------------------------------------------

/** The steps of an email's life, rebuilt from its row. Pure, so it is easy to test. */
export function buildTimeline(email: Email): TimelineEvent[] {
  const events: TimelineEvent[] = [
    { kind: 'scheduled', at: email.originalScheduledAt.toISOString() },
  ];
  if (email.scheduledAt.getTime() !== email.originalScheduledAt.getTime()) {
    events.push({
      kind: 'deferred',
      at: email.scheduledAt.toISOString(),
      from: email.originalScheduledAt.toISOString(),
    });
  }
  if (email.claimedAt) events.push({ kind: 'sending', at: email.claimedAt.toISOString() });
  if (email.status === 'sent' && email.sentAt) {
    events.push({ kind: 'sent', at: email.sentAt.toISOString() });
  }
  if (email.status === 'failed' || email.status === 'uncertain') {
    events.push({
      kind: email.status,
      at: email.updatedAt.toISOString(),
      ...(email.lastError ? { detail: email.lastError } : {}),
    });
  }
  return events;
}

/** One email with its full body. Scoped to the owner: someone else's id is simply "not found". */
export async function getEmailDetail(userId: string, emailId: string): Promise<EmailDetail> {
  const [row] = await db
    .select({
      ...emailRowColumns,
      body: campaigns.body,
      senderLabel: senders.label,
    })
    .from(emails)
    .innerJoin(senders, eq(emails.senderId, senders.id))
    .innerJoin(campaigns, eq(emails.campaignId, campaigns.id))
    .where(and(eq(emails.id, emailId), eq(emails.userId, userId)))
    .limit(1);
  if (!row) throw new AppError(404, 'NOT_FOUND', 'Email not found');

  return {
    ...toEmailRow(row),
    body: row.body,
    attempts: row.email.attempts,
    senderLabel: row.senderLabel,
    createdAt: row.email.createdAt.toISOString(),
    timeline: buildTimeline(row.email),
  };
}

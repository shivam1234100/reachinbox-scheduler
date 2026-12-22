import { randomUUID } from 'node:crypto';
import { inArray, sql } from 'drizzle-orm';
import { db } from '../src/db/client.js';
import {
  campaigns,
  emails,
  senders,
  users,
  type Campaign,
  type Email,
  type Sender,
  type User,
} from '../src/db/schema.js';
import { encrypt } from '../src/lib/crypto.js';
import { issueSession } from '../src/modules/auth/sessions.repo.js';
import { env } from '../src/config/env.js';
import { redis } from '../src/lib/redis.js';
import { closeQueues, getEmailQueue } from '../src/queues/emailQueue.js';
import { closeNotificationQueue, getNotificationQueue } from '../src/queues/notificationQueue.js';
import { closeSearchQueue, getSearchQueue } from '../src/queues/searchQueue.js';
import { closeMaintenanceQueue, getMaintenanceQueue } from '../src/queues/maintenanceQueue.js';
import { es } from '../src/lib/elastic.js';
import { recreateEmailsIndex } from '../src/modules/search/indexAdmin.js';

const created: string[] = [];

/** Inserts a user with a unique Google subject so test files can run in parallel. */
export async function createTestUser(
  overrides: Partial<typeof users.$inferInsert> = {},
): Promise<User> {
  const id = randomUUID();
  const [row] = await db
    .insert(users)
    .values({
      googleSub: `test-sub-${id}`,
      email: `user-${id}@example.test`,
      name: 'Test User',
      avatarUrl: 'https://example.test/avatar.png',
      ...overrides,
    })
    .returning();
  if (!row) throw new Error('insert returned no row');
  created.push(row.id);
  return row;
}

/** Deletes everything created through createTestUser (cascades to dependent rows). */
export async function cleanupTestUsers(): Promise<void> {
  if (created.length === 0) return;
  await db.delete(users).where(inArray(users.id, created.splice(0)));
}

/** A sender whose SMTP details are fake: tests send through a no-network transport. */
export async function createTestSender(
  overrides: Partial<typeof senders.$inferInsert> = {},
): Promise<Sender> {
  const id = randomUUID();
  const [row] = await db
    .insert(senders)
    .values({
      label: `Test sender ${id.slice(0, 4)}`,
      email: `sender-${id}@ethereal.test`,
      smtpHost: 'smtp.invalid',
      smtpPort: 587,
      smtpSecure: false,
      smtpUser: `sender-${id}@ethereal.test`,
      smtpPassEnc: encrypt('not-a-real-password'),
      ...overrides,
    })
    .returning();
  if (!row) throw new Error('insert returned no row');
  return row;
}

/** A campaign row without going through the API. */
export async function createTestCampaign(
  userId: string,
  senderId: string,
  overrides: Partial<typeof campaigns.$inferInsert> = {},
): Promise<Campaign> {
  const [row] = await db
    .insert(campaigns)
    .values({
      userId,
      subject: 'Subject',
      body: 'Body',
      senderMode: 'single',
      senderId,
      startAt: new Date(),
      delayBetweenMs: 0,
      hourlyLimit: 100,
      totalRecipients: 1,
      ...overrides,
    })
    .returning();
  if (!row) throw new Error('insert returned no row');
  return row;
}

/** Inserts email rows for a campaign, in chunks. `make(i)` can override any column per row. */
export async function insertEmails(
  campaign: Campaign,
  count: number,
  make: (index: number) => Partial<typeof emails.$inferInsert> = () => ({}),
): Promise<Email[]> {
  const rows: Email[] = [];
  for (let start = 0; start < count; start += 1000) {
    const values = Array.from({ length: Math.min(1000, count - start) }, (_, k) => {
      const i = start + k;
      const id = randomUUID();
      const at = new Date(Date.now() + i * 1000);
      return {
        id,
        campaignId: campaign.id,
        userId: campaign.userId,
        senderId: campaign.senderId!,
        recipient: `lead${i}-${id.slice(0, 6)}@example.test`,
        subject: campaign.subject,
        scheduledAt: at,
        originalScheduledAt: at,
        jobId: `email-${id}`,
        ...make(i),
      };
    });
    rows.push(...(await db.insert(emails).values(values).returning()));
  }
  return rows;
}

/**
 * Empties the data tables. Only ever runs against a database whose name ends in _test, and
 * the test files run one at a time, so nothing else is using the rows.
 */
export async function resetDatabase(): Promise<void> {
  const result = await db.execute<{ name: string }>(sql`select current_database() as name`);
  const name = result.rows[0]?.name ?? '';
  if (!name.endsWith('_test')) throw new Error(`Refusing to wipe database "${name}"`);
  await db.execute(
    sql`truncate table send_log, emails, campaigns, notification_log, slack_connections, senders, sessions, outbox, users restart identity cascade`,
  );
}

/** Removes every job in the test-prefixed email queue. */
export async function resetQueue(): Promise<void> {
  await getEmailQueue().obliterate({ force: true });
  await getNotificationQueue().obliterate({ force: true });
  await getSearchQueue().obliterate({ force: true });
  await getMaintenanceQueue().obliterate({ force: true });
}

/** Empties the test search index (and recreates it with the real mapping). Test index only. */
export async function resetSearchIndex(): Promise<void> {
  if (!env.ES_EMAILS_INDEX.endsWith('-test')) {
    throw new Error(`Refusing to wipe Elasticsearch index "${env.ES_EMAILS_INDEX}"`);
  }
  await recreateEmailsIndex();
  await es.indices.refresh({ index: env.ES_EMAILS_INDEX });
}

/**
 * Deletes every key under the test prefix. Refuses to run unless that prefix ends in "-test", so
 * it can never touch the keys the development stack uses.
 */
export async function resetRedisKeys(): Promise<void> {
  if (!env.REDIS_KEY_PREFIX.endsWith('-test')) {
    throw new Error(`Refusing to delete Redis keys under prefix "${env.REDIS_KEY_PREFIX}"`);
  }
  let cursor = '0';
  do {
    const [next, keys] = await redis.scan(
      cursor,
      'MATCH',
      `${env.REDIS_KEY_PREFIX}:*`,
      'COUNT',
      500,
    );
    if (keys.length > 0) await redis.del(...keys);
    cursor = next;
  } while (cursor !== '0');
}

export async function closeTestQueues(): Promise<void> {
  await closeQueues();
  await closeNotificationQueue();
  await closeSearchQueue();
  await closeMaintenanceQueue();
}

/** A real session (row + signed cookie), exactly what logging in creates. */
export async function sessionCookieFor(userId: string): Promise<string> {
  return `ri_session=${await issueSession(userId, 'vitest')}`;
}

/** Polls until `check` returns a value, or throws after `timeoutMs`. */
export async function waitFor<T>(
  check: () => Promise<T | undefined | null | false>,
  { timeoutMs = 15_000, intervalMs = 100, what = 'condition' } = {},
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > deadline)
      throw new Error(`Timed out after ${timeoutMs}ms waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
}

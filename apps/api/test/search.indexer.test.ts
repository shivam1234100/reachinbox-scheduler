import { Client } from '@elastic/elasticsearch';
import { eq } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { env } from '../src/config/env.js';
import { db } from '../src/db/client.js';
import { campaigns, emails } from '../src/db/schema.js';
import { es } from '../src/lib/elastic.js';
import { ensureEmailsIndex, recreateEmailsIndex } from '../src/modules/search/indexAdmin.js';
import { indexEmails, SearchUnavailableError } from '../src/modules/search/indexer.js';
import {
  closeTestQueues,
  createTestCampaign,
  createTestSender,
  createTestUser,
  insertEmails,
  resetDatabase,
  resetSearchIndex,
} from './helpers.js';

const INDEX = env.ES_EMAILS_INDEX;

async function getDoc(id: string) {
  try {
    return await es.get<Record<string, unknown>>({ index: INDEX, id });
  } catch (err) {
    if ((err as { statusCode?: number }).statusCode === 404) return undefined;
    throw err;
  }
}

const countDocs = async () => (await es.count({ index: INDEX })).count;

beforeEach(async () => {
  await resetDatabase();
  await resetSearchIndex();
});

afterAll(async () => {
  await resetDatabase();
  await resetSearchIndex();
  await closeTestQueues();
});

async function seed(count = 1) {
  const user = await createTestUser();
  const sender = await createTestSender();
  const campaign = await createTestCampaign(user.id, sender.id, {
    subject: 'Quick question about Q1 hiring',
    body: 'Hi there, we are hiring engineers',
    totalRecipients: count,
  });
  const rows = await insertEmails(campaign, count);
  return { user, sender, campaign, rows };
}

describe('the emails index', () => {
  it('is created with the spec mapping, and only once', async () => {
    await es.indices.delete({ index: INDEX });
    expect(await ensureEmailsIndex()).toBe(true);
    expect(await ensureEmailsIndex()).toBe(false);

    const mapping = (await es.indices.getMapping({ index: INDEX }))[INDEX]!.mappings
      .properties as Record<string, { type: string; fields?: Record<string, { type: string }> }>;
    expect(mapping.recipient).toMatchObject({
      type: 'search_as_you_type',
      fields: { raw: { type: 'keyword' } },
    });
    expect(mapping.subject?.type).toBe('search_as_you_type');
    expect(mapping.body?.type).toBe('text');
    expect(mapping.userId?.type).toBe('keyword');
    expect(mapping.status?.type).toBe('keyword');
    expect(mapping.scheduledAt?.type).toBe('date');
    expect(mapping.updatedAt?.type).toBe('date');

    const settings = (await es.indices.getSettings({ index: INDEX }))[INDEX]!.settings!.index!;
    expect(settings.number_of_shards).toBe('1');
    expect(settings.number_of_replicas).toBe('0');
  });

  it('survives several processes creating it at the same moment', async () => {
    await es.indices.delete({ index: INDEX });
    const results = await Promise.all(Array.from({ length: 6 }, () => ensureEmailsIndex()));
    expect(results.filter(Boolean)).toHaveLength(1); // exactly one creator, nobody threw
    expect(await es.indices.exists({ index: INDEX })).toBe(true);
  });

  it('can be recreated, which empties it', async () => {
    const { rows } = await seed(2);
    await indexEmails(
      rows.map((r) => r.id),
      { refresh: true },
    );
    expect(await countDocs()).toBe(2);
    await recreateEmailsIndex();
    expect(await countDocs()).toBe(0);
  });
});

describe('indexEmails', () => {
  it('writes the current Postgres state, with _id = the email id', async () => {
    const { rows, user, campaign, sender } = await seed(1);
    const email = rows[0]!;

    const result = await indexEmails([email.id], { refresh: true });

    expect(result).toEqual({ indexed: 1, removed: 0, superseded: 0, rejected: 0 });
    const doc = await getDoc(email.id);
    expect(doc?._id).toBe(email.id);
    expect(doc?._source).toMatchObject({
      id: email.id,
      userId: user.id,
      campaignId: campaign.id,
      recipient: email.recipient,
      subject: 'Quick question about Q1 hiring',
      body: 'Hi there, we are hiring engineers', // the body lives on the campaign
      senderEmail: sender.email,
      status: 'scheduled',
      scheduledAt: email.scheduledAt.toISOString(),
      sentAt: null,
    });
    expect(doc?._version).toBe(email.updatedAt.getTime()); // updated_at is the external version
  });

  it('is idempotent: indexing the same email twice leaves one document', async () => {
    const { rows } = await seed(3);
    const ids = rows.map((r) => r.id);
    await indexEmails(ids, { refresh: true });
    const again = await indexEmails(ids, { refresh: true });
    expect(again).toMatchObject({ indexed: 3, superseded: 0 });
    expect(await countDocs()).toBe(3);
  });

  it('follows a state change: the same id now has the new status', async () => {
    const { rows } = await seed(1);
    const id = rows[0]!.id;
    await indexEmails([id], { refresh: true });

    await db
      .update(emails)
      .set({ status: 'sent', sentAt: new Date(), updatedAt: new Date(Date.now() + 5) })
      .where(eq(emails.id, id));
    await indexEmails([id], { refresh: true });

    const source = (await getDoc(id))?._source;
    expect(source).toMatchObject({ status: 'sent' });
    expect(source?.sentAt).toEqual(expect.any(String));
    expect(await countDocs()).toBe(1);
  });

  it('never lets a job that read older data overwrite newer data', async () => {
    const { rows } = await seed(1);
    const id = rows[0]!.id;
    // The newer state is indexed first ...
    await db
      .update(emails)
      .set({ status: 'sent', updatedAt: new Date('2030-01-01T00:00:10Z') })
      .where(eq(emails.id, id));
    await indexEmails([id], { refresh: true });

    // ... then a slow job arrives holding the older state (the row as it was 10 seconds before).
    await db
      .update(emails)
      .set({ status: 'sending', updatedAt: new Date('2030-01-01T00:00:00Z') })
      .where(eq(emails.id, id));
    const late = await indexEmails([id], { refresh: true });

    expect(late).toMatchObject({ indexed: 0, superseded: 1, rejected: 0 });
    expect((await getDoc(id))?._source).toMatchObject({ status: 'sent' }); // the newer one stays
  });

  it('removes documents whose rows no longer exist, and ignores ids it never had', async () => {
    const { rows, campaign } = await seed(2);
    await indexEmails(
      rows.map((r) => r.id),
      { refresh: true },
    );
    expect(await countDocs()).toBe(2);

    await db.delete(campaigns).where(eq(campaigns.id, campaign.id)); // cascades to the emails
    const result = await indexEmails(
      [...rows.map((r) => r.id), '11111111-1111-4111-8111-111111111111'],
      { refresh: true },
    );

    expect(result).toMatchObject({ indexed: 0, removed: 3, rejected: 0 });
    expect(await countDocs()).toBe(0);
  });

  it('does nothing, and asks nothing of Elasticsearch, for an empty list', async () => {
    const dead = new Client({ node: 'http://localhost:1', maxRetries: 0 });
    expect(await indexEmails([], { client: dead })).toEqual({
      indexed: 0,
      removed: 0,
      superseded: 0,
      rejected: 0,
    });
    await dead.close();
  });

  it('fails with a retryable error while Elasticsearch is unreachable', async () => {
    const { rows } = await seed(1);
    const dead = new Client({ node: 'http://localhost:1', maxRetries: 0, requestTimeout: 500 });

    await expect(indexEmails([rows[0]!.id], { client: dead })).rejects.toBeInstanceOf(
      SearchUnavailableError,
    );
    await dead.close();
  });

  it('creates the index with the right mapping if it vanished, instead of letting ES guess one', async () => {
    const { rows } = await seed(1);
    await es.indices.delete({ index: INDEX });

    await indexEmails([rows[0]!.id], { refresh: true });

    const props = (await es.indices.getMapping({ index: INDEX }))[INDEX]!.mappings
      .properties as Record<string, { type: string }>;
    expect(props.recipient?.type).toBe('search_as_you_type');
  });

  it('reads the body from the campaign even when the campaign text has special characters', async () => {
    const { rows, campaign } = await seed(1);
    await db
      .update(campaigns)
      .set({ body: 'Prix: 5 € — "quoted" <tag> & ünïcode' })
      .where(eq(campaigns.id, campaign.id));
    await indexEmails([rows[0]!.id], { refresh: true });
    expect((await getDoc(rows[0]!.id))?._source?.body).toBe('Prix: 5 € — "quoted" <tag> & ünïcode');
  });
});

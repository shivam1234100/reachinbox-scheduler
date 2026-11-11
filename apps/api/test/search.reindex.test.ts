import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { env } from '../src/config/env.js';
import { es } from '../src/lib/elastic.js';
import { indexEmails } from '../src/modules/search/indexer.js';
import { reindexAll } from '../src/modules/search/reindex.js';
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
const ids = async () => {
  await es.indices.refresh({ index: INDEX });
  const res = await es.search({
    index: INDEX,
    size: 10_000,
    _source: false,
    query: { match_all: {} },
  });
  return res.hits.hits.map((h) => h._id).sort();
};

beforeEach(async () => {
  await resetDatabase();
  await resetSearchIndex();
});

afterAll(async () => {
  await resetDatabase();
  await resetSearchIndex();
  await closeTestQueues();
  await es.close();
});

async function seed(count: number) {
  const user = await createTestUser();
  const sender = await createTestSender();
  const campaign = await createTestCampaign(user.id, sender.id, { totalRecipients: count });
  return insertEmails(campaign, count);
}

describe('reindexAll (npm run es:reindex)', () => {
  it('makes the index match Postgres exactly: missing rows added, orphans dropped', async () => {
    const rows = await seed(4);
    await indexEmails([rows[0]!.id, rows[1]!.id], { refresh: true }); // a partly filled index
    await es.index({
      index: INDEX,
      id: '99999999-9999-4999-8999-999999999999', // no such email in Postgres
      document: { id: '99999999-9999-4999-8999-999999999999', status: 'scheduled' },
      refresh: true,
    });

    const result = await reindexAll();

    expect(result).toEqual({ read: 4, indexed: 4, failed: 0, failures: [] });
    expect(await ids()).toEqual(rows.map((r) => r.id).sort());
  });

  it('applies the current mapping, even to an index that was created with another', async () => {
    await es.indices.delete({ index: INDEX });
    await es.indices.create({ index: INDEX }); // dynamic mapping: recipient would be plain text
    await reindexAll();
    const props = (await es.indices.getMapping({ index: INDEX }))[INDEX]!.mappings
      .properties as Record<string, { type: string }>;
    expect(props.recipient?.type).toBe('search_as_you_type');
  });

  it('loads in batches: 2,500 emails make three bulk loads, all searchable straight away', async () => {
    await seed(2500);
    const result = await reindexAll();
    expect(result).toMatchObject({ read: 2500, indexed: 2500, failed: 0 });
    expect((await es.count({ index: INDEX })).count).toBe(2500); // refreshed before it returns
  });

  it('works on an empty database and on a missing index', async () => {
    await es.indices.delete({ index: INDEX });
    expect(await reindexAll()).toEqual({ read: 0, indexed: 0, failed: 0, failures: [] });
    expect(await es.indices.exists({ index: INDEX })).toBe(true);
  });

  it('can be run twice in a row', async () => {
    await seed(3);
    await reindexAll();
    expect(await reindexAll()).toMatchObject({ read: 3, indexed: 3, failed: 0 });
    expect((await ids()).length).toBe(3);
  });
});

import { eq } from 'drizzle-orm';
import request from 'supertest';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { env } from '../src/config/env.js';
import { db } from '../src/db/client.js';
import { emails } from '../src/db/schema.js';
import { es } from '../src/lib/elastic.js';
import { indexEmails, SearchUnavailableError } from '../src/modules/search/indexer.js';
import { reindexAll } from '../src/modules/search/reindex.js';
import { enqueueSearchIndex, getSearchQueue } from '../src/queues/searchQueue.js';
import {
  createSearchProcessor,
  createSearchWorker,
  searchBackoff,
  type SearchWorkerHandle,
} from '../src/workers/search.worker.js';
import {
  closeTestQueues,
  createTestCampaign,
  createTestSender,
  createTestUser,
  insertEmails,
  resetDatabase,
  resetQueue,
  resetSearchIndex,
  sessionCookieFor,
  waitFor,
} from './helpers.js';

let handle: SearchWorkerHandle | undefined;
const startWorker = (deps?: Parameters<typeof createSearchWorker>[0]) =>
  (handle = createSearchWorker(deps));

const docCount = async () => {
  await es.indices.refresh({ index: env.ES_EMAILS_INDEX });
  return (await es.count({ index: env.ES_EMAILS_INDEX })).count;
};

beforeEach(async () => {
  await resetDatabase();
  await resetQueue();
  await resetSearchIndex();
});

afterEach(async () => {
  await handle?.close();
  handle = undefined;
});

afterAll(async () => {
  await resetQueue();
  await resetDatabase();
  await resetSearchIndex();
  await closeTestQueues();
  await es.close();
});

async function seed(count: number) {
  const user = await createTestUser();
  const sender = await createTestSender();
  const campaign = await createTestCampaign(user.id, sender.id, { totalRecipients: count });
  return { user, rows: await insertEmails(campaign, count) };
}

describe('the backoff', () => {
  it('doubles from SEARCH_JOB_BACKOFF_MS and stops at the cap', () => {
    // The tests run with 100 ms and a 400 ms cap.
    expect([1, 2, 3, 4, 5, 6, 50].map(searchBackoff)).toEqual([100, 200, 400, 400, 400, 400, 400]);
  });
});

describe('the search-index queue and worker', () => {
  it('turns a queued job into documents', async () => {
    const { rows } = await seed(3);
    startWorker();

    await enqueueSearchIndex(rows.map((r) => r.id));

    await waitFor(async () => (await docCount()) === 3, { what: '3 documents' });
  });

  it('splits a long list into several jobs', async () => {
    const ids = Array.from({ length: 1201 }, () => crypto.randomUUID());
    await enqueueSearchIndex(ids);
    const jobs = await getSearchQueue().getJobs(['waiting']);
    expect(jobs.map((j) => j.data.emailIds.length).sort((a, b) => b - a)).toEqual([500, 500, 201]);
  });

  it('indexes the state at the time the job RUNS, not at the time it was queued', async () => {
    const { rows } = await seed(1);
    await enqueueSearchIndex([rows[0]!.id]); // queued while the email is "scheduled" ...
    await db
      .update(emails)
      .set({ status: 'sent', sentAt: new Date(), updatedAt: new Date(Date.now() + 5) })
      .where(eq(emails.id, rows[0]!.id)); // ... and it changes before any worker looks

    startWorker();

    await waitFor(async () => (await docCount()) === 1, { what: 'the document' });
    const doc = await es.get<{ status: string }>({ index: env.ES_EMAILS_INDEX, id: rows[0]!.id });
    expect(doc._source?.status).toBe('sent');
  });

  it('keeps going through an outage: jobs retry and the backlog catches up afterwards', async () => {
    const { rows } = await seed(6);
    let up = false;
    let calls = 0;
    startWorker({
      indexEmails: async (ids) => {
        calls += 1;
        if (!up) throw new SearchUnavailableError('connect ECONNREFUSED');
        return indexEmails(ids);
      },
    });

    // Six updates arrive while Elasticsearch is "down". Nothing is lost, nothing is indexed.
    for (const row of rows) await enqueueSearchIndex([row.id]);
    await waitFor(async () => calls >= 6, { what: 'the first failed attempts' });
    expect(await docCount()).toBe(0);
    const queue = getSearchQueue();
    expect((await queue.getJobCounts('failed')).failed).toBe(0); // still retrying, not given up

    up = true; // Elasticsearch comes back

    await waitFor(async () => (await docCount()) === 6, { what: 'the backlog to catch up' });
    await waitFor(async () => (await queue.getJobCounts('completed')).completed === 6, {
      what: 'all jobs completed',
    });
    expect((await queue.getJobCounts('failed')).failed).toBe(0);
  });

  it('retries a job with growing delays and counts the attempts', async () => {
    const { rows } = await seed(1);
    const attemptTimes: number[] = [];
    startWorker({
      indexEmails: async (ids) => {
        attemptTimes.push(Date.now());
        if (attemptTimes.length < 3) throw new SearchUnavailableError('down');
        return indexEmails(ids);
      },
    });

    await enqueueSearchIndex([rows[0]!.id]);

    await waitFor(async () => (await docCount()) === 1, { what: 'the document' });
    expect(attemptTimes).toHaveLength(3);
    // Backoff before attempts 2 and 3 is 100 ms and 200 ms.
    expect(attemptTimes[1]! - attemptTimes[0]!).toBeGreaterThanOrEqual(90);
    expect(attemptTimes[2]! - attemptTimes[1]!).toBeGreaterThanOrEqual(180);
  });

  it('gives up after SEARCH_JOB_ATTEMPTS, and `es:reindex` still repairs the index', async () => {
    const { rows } = await seed(2);
    let calls = 0;
    startWorker({
      indexEmails: async () => {
        calls += 1;
        throw new SearchUnavailableError('down for a long time');
      },
    });

    await enqueueSearchIndex(rows.map((r) => r.id));

    const queue = getSearchQueue();
    await waitFor(async () => (await queue.getJobCounts('failed')).failed === 1, {
      what: 'the job to give up',
      timeoutMs: 20_000,
    });
    expect(calls).toBe(env.SEARCH_JOB_ATTEMPTS);
    expect(await docCount()).toBe(0);

    const result = await reindexAll();
    expect(result).toMatchObject({ read: 2, indexed: 2, failed: 0 });
    expect(await docCount()).toBe(2);
  });

  it('fails a malformed job once, without retrying it', async () => {
    startWorker();
    const queue = getSearchQueue();
    await queue.add('upsert', { emailIds: ['not-a-uuid'] });

    await waitFor(async () => (await queue.getJobCounts('failed')).failed === 1, {
      what: 'the job to fail',
    });
    const [failed] = await queue.getJobs(['failed']);
    expect(failed?.attemptsMade).toBe(1);
  });

  it('a processor rejects an empty list', async () => {
    const process = createSearchProcessor({ indexEmails: async () => ({}) as never });
    await expect(process({ data: { emailIds: [] } })).rejects.toThrow(/no valid emailIds/);
  });
});

describe('creating a campaign makes it searchable', () => {
  it('through the real API: POST /api/campaigns, then a search finds it', async () => {
    const app = createApp();
    const user = await createTestUser();
    await createTestSender();
    const cookie = await sessionCookieFor(user.id);
    startWorker();

    const started = Date.now();
    const created = await request(app)
      .post('/api/campaigns')
      .set('Cookie', cookie)
      .send({
        subject: 'Searchable subject line',
        body: 'Hello',
        senderMode: 'rotate',
        senderId: null,
        recipients: ['ada@lovelace.test', 'grace@hopper.test'],
        startAt: new Date(Date.now() + 3_600_000).toISOString(),
        delayBetweenSeconds: 5,
        hourlyLimit: 100,
      });
    expect(created.status).toBe(201);

    const hit = await waitFor(
      async () => {
        const res = await request(app)
          .get('/api/emails/search')
          .query({ q: 'lovelace' })
          .set('Cookie', cookie);
        return res.body.total === 1 ? res : undefined;
      },
      { what: 'the new email to be searchable', intervalMs: 50 },
    );
    expect(hit.body.items[0]).toMatchObject({
      recipient: 'ada@lovelace.test',
      status: 'scheduled',
    });
    // The spec asks for roughly 2 s. ES refreshes every second, so allow headroom for a busy CI box.
    expect(Date.now() - started).toBeLessThan(5_000);
  });

  it('still schedules the campaign when the search queue cannot be written to', async () => {
    const app = createApp();
    const user = await createTestUser();
    await createTestSender();
    const cookie = await sessionCookieFor(user.id);
    const queue = getSearchQueue();
    const original = queue.add.bind(queue);
    queue.add = (async () => {
      throw new Error('redis is having a moment');
    }) as typeof queue.add;

    try {
      const res = await request(app)
        .post('/api/campaigns')
        .set('Cookie', cookie)
        .send({
          subject: 'No search today',
          body: 'Hello',
          senderMode: 'rotate',
          senderId: null,
          recipients: ['x@y.test'],
          startAt: new Date(Date.now() + 3_600_000).toISOString(),
          delayBetweenSeconds: 5,
          hourlyLimit: 100,
        });
      expect(res.status).toBe(201); // search is a convenience, never a reason to refuse work
      expect(res.body.totalScheduled).toBe(1);
    } finally {
      queue.add = original;
    }
  });
});

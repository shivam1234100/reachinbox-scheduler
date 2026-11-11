import { Client } from '@elastic/elasticsearch';
import { eq } from 'drizzle-orm';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { env } from '../src/config/env.js';
import { db } from '../src/db/client.js';
import { emails, type Campaign, type Email, type Sender, type User } from '../src/db/schema.js';
import { es } from '../src/lib/elastic.js';
import { AppError } from '../src/lib/errors.js';
import { indexEmails } from '../src/modules/search/indexer.js';
import { searchEmails } from '../src/modules/search/service.js';
import {
  closeTestQueues,
  createTestCampaign,
  createTestSender,
  createTestUser,
  insertEmails,
  resetDatabase,
  resetSearchIndex,
  sessionCookieFor,
} from './helpers.js';

const app = createApp();

let alice: User;
let bob: User;
let cookie: string;
let sender: Sender;
let hiring: Campaign;
let pricing: Campaign;
let hiringRows: Email[];
let pricingRows: Email[];

const search = (query: Record<string, string | number>, who = cookie) =>
  request(app).get('/api/emails/search').query(query).set('Cookie', who);

const recipientsOf = (res: request.Response): string[] =>
  (res.body.items as Array<{ recipient: string }>).map((i) => i.recipient);

async function indexAll() {
  const rows = await db.select({ id: emails.id }).from(emails);
  await indexEmails(
    rows.map((r) => r.id),
    { refresh: true },
  );
}

beforeAll(() => {
  expect(env.ES_EMAILS_INDEX).toMatch(/-test$/);
});

beforeEach(async () => {
  await resetDatabase();
  await resetSearchIndex();
  alice = await createTestUser();
  bob = await createTestUser();
  cookie = await sessionCookieFor(alice.id);
  sender = await createTestSender();

  hiring = await createTestCampaign(alice.id, sender.id, {
    subject: 'Quick question about Q1 hiring',
    body: 'We would love to talk about engineers',
    totalRecipients: 3,
  });
  pricing = await createTestCampaign(alice.id, sender.id, {
    subject: 'Pricing proposal for Acme',
    body: 'Attached is the enterprise quotation',
    totalRecipients: 2,
  });
  const names = ['alice.johnson@acme.test', 'bob.smith@globex.test', 'carol@initech.test'];
  hiringRows = await insertEmails(hiring, 3, (i) => ({ recipient: names[i]! }));
  pricingRows = await insertEmails(pricing, 2, (i) => ({
    recipient: ['dave@acme.test', 'erin@umbrella.test'][i]!,
  }));

  // Bob owns an email that would match the same searches.
  const bobsCampaign = await createTestCampaign(bob.id, sender.id, {
    subject: 'Quick question about Q1 hiring',
    body: 'Bob wrote this',
    totalRecipients: 1,
  });
  await insertEmails(bobsCampaign, 1, () => ({ recipient: 'alice.johnson@bobs-company.test' }));

  await indexAll();
});

afterAll(async () => {
  await resetDatabase();
  await resetSearchIndex();
  await closeTestQueues();
  await es.close();
});

describe('GET /api/emails/search: access and validation', () => {
  it('needs a session', async () => {
    const res = await request(app).get('/api/emails/search').query({ q: 'acme' });
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('UNAUTHORIZED');
  });

  it.each([
    ['no q', {}],
    ['a blank q', { q: '   ' }],
    ['a q that is too long', { q: 'x'.repeat(env.SEARCH_MAX_QUERY_LENGTH + 1) }],
    ['an unknown tab', { q: 'acme', tab: 'archive' }],
    ['page 0', { q: 'acme', page: 0 }],
    ['a fractional page', { q: 'acme', page: 1.5 }],
    ['size 0', { q: 'acme', size: 0 }],
    ['a size over the maximum', { q: 'acme', size: env.SEARCH_MAX_PAGE_SIZE + 1 }],
    ['a page past the result window', { q: 'acme', page: 1000, size: 100 }],
  ])('answers 400 VALIDATION_ERROR for %s', async (_name, query) => {
    const res = await search(query as Record<string, string | number>);
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
  });

  it('rejects q given twice instead of guessing', async () => {
    const res = await request(app).get('/api/emails/search?q=acme&q=globex').set('Cookie', cookie);
    expect(res.status).toBe(400);
  });

  it('accepts a q that is exactly the maximum length', async () => {
    const res = await search({ q: 'a'.repeat(env.SEARCH_MAX_QUERY_LENGTH) });
    expect(res.status).toBe(200);
  });
});

describe('GET /api/emails/search: matching', () => {
  it('finds a partial email address as you type it', async () => {
    for (const typed of ['ali', 'alice.jo', 'alice.johnson@ac', 'alice.johnson@acme.test']) {
      const res = await search({ q: typed });
      expect(res.status).toBe(200);
      expect(recipientsOf(res), `typed "${typed}"`).toEqual(['alice.johnson@acme.test']);
    }
  });

  it('finds by the domain part of an address', async () => {
    const res = await search({ q: 'acme' });
    // alice.johnson@acme.test, dave@acme.test (recipients) and "Pricing proposal for Acme" (subject)
    expect(recipientsOf(res).sort()).toEqual(
      ['alice.johnson@acme.test', 'dave@acme.test', 'erin@umbrella.test'].sort(),
    );
  });

  it('finds a half-typed subject word, and narrows as more words are typed', async () => {
    expect(recipientsOf(await search({ q: 'hir' }))).toHaveLength(3);
    expect(recipientsOf(await search({ q: 'quick que' }))).toHaveLength(3);
    expect(recipientsOf(await search({ q: 'quick pric' }))).toEqual([]);
  });

  it('finds words that only appear in the body', async () => {
    const res = await search({ q: 'quotation' });
    expect(recipientsOf(res).sort()).toEqual(['dave@acme.test', 'erin@umbrella.test']);
  });

  it('is not case sensitive', async () => {
    expect(recipientsOf(await search({ q: 'ALICE.JOHNSON' }))).toEqual(['alice.johnson@acme.test']);
  });

  it('returns nothing, not an error, when nothing matches', async () => {
    const res = await search({ q: 'zebra' });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ items: [], total: 0, totalPages: 0, page: 1 });
  });

  it('copes with query characters that mean something to a search engine', async () => {
    for (const q of ['"alice', 'alice*', '(alice', 'a:b', '\\', 'alice AND', '+-!', '[', '{']) {
      const res = await search({ q });
      expect(res.status, `q=${q}`).toBe(200);
    }
  });

  it('returns each email as the dashboard shows it, plus highlights', async () => {
    const res = await search({ q: 'alice.jo' });
    const hit = res.body.items[0];
    expect(hit).toMatchObject({
      id: hiringRows[0]!.id,
      campaignId: hiring.id,
      recipient: 'alice.johnson@acme.test',
      subject: 'Quick question about Q1 hiring',
      senderEmail: sender.email,
      status: 'scheduled',
      lastError: null,
      previewUrl: null,
      sentAt: null,
    });
    expect(hit.scheduledAt).toEqual(expect.any(String));
    expect(hit.highlights.recipient).toBe('<mark>alice.johnson</mark>@acme.test');
    expect(hit).not.toHaveProperty('body');
    expect(hit).not.toHaveProperty('claimToken');
  });

  it('highlights are HTML-escaped, so a subject cannot inject markup', async () => {
    await db
      .update(emails)
      .set({ subject: 'Hello <img src=x onerror=alert(1)> there', updatedAt: new Date() })
      .where(eq(emails.id, hiringRows[2]!.id));
    await indexAll();

    const res = await search({ q: 'there' });
    const highlight = res.body.items.find((i: { id: string }) => i.id === hiringRows[2]!.id)
      .highlights.subject;
    expect(highlight).toContain('&lt;img');
    expect(highlight).toContain('<mark>there</mark>');
    expect(highlight).not.toContain('<img');
  });

  it('shows a body excerpt with the match marked', async () => {
    const res = await search({ q: 'quotation' });
    expect(res.body.items[0].highlights.body).toBe(
      'Attached is the enterprise <mark>quotation</mark>',
    );
  });
});

describe('GET /api/emails/search: tabs and ownership', () => {
  it('Scheduled shows scheduled, deferred and sending. Sent shows sent and failed', async () => {
    const statuses = ['scheduled', 'deferred', 'sending', 'sent', 'failed'] as const;
    const campaign = await createTestCampaign(alice.id, sender.id, {
      subject: 'Tabcheck',
      totalRecipients: 5,
    });
    const rows = await insertEmails(campaign, 5, (i) => ({
      recipient: `${statuses[i]}@tabs.test`,
      status: statuses[i]!,
    }));
    await indexEmails(
      rows.map((r) => r.id),
      { refresh: true },
    );

    const scheduled = await search({ q: 'tabcheck', tab: 'scheduled' });
    expect(recipientsOf(scheduled)).toEqual([
      'scheduled@tabs.test',
      'deferred@tabs.test',
      'sending@tabs.test',
    ]);
    const sent = await search({ q: 'tabcheck', tab: 'sent' });
    expect(recipientsOf(sent).sort()).toEqual(['failed@tabs.test', 'sent@tabs.test']);
  });

  it('defaults to the Scheduled tab', async () => {
    const res = await search({ q: 'acme' });
    expect(res.body.items.every((i: { status: string }) => i.status === 'scheduled')).toBe(true);
  });

  it("never returns another user's emails", async () => {
    const mine = await search({ q: 'alice.johnson' });
    expect(recipientsOf(mine)).toEqual(['alice.johnson@acme.test']);

    const bobCookie = await sessionCookieFor(bob.id);
    const bobs = await search({ q: 'alice.johnson' }, bobCookie);
    expect(recipientsOf(bobs)).toEqual(['alice.johnson@bobs-company.test']);
    expect(bobs.body.total).toBe(1);
  });

  it('a user with no emails gets an empty list', async () => {
    const carl = await createTestUser();
    const res = await search({ q: 'acme' }, await sessionCookieFor(carl.id));
    expect(res.body.total).toBe(0);
  });
});

describe('GET /api/emails/search: paging and order', () => {
  it('pages through results without repeating or skipping, soonest first on Scheduled', async () => {
    const campaign = await createTestCampaign(alice.id, sender.id, {
      subject: 'Paging marker',
      totalRecipients: 5,
    });
    const rows = await insertEmails(campaign, 5, (i) => ({
      recipient: `p${i}@paging.test`,
      scheduledAt: new Date(Date.UTC(2031, 0, 1, 0, i)),
    }));
    await indexEmails(
      rows.map((r) => r.id),
      { refresh: true },
    );

    const seen: string[] = [];
    for (const page of [1, 2, 3]) {
      const res = await search({ q: 'paging marker', page, size: 2 });
      expect(res.body).toMatchObject({ total: 5, totalPages: 3, page, size: 2 });
      seen.push(...recipientsOf(res));
    }
    expect(seen).toEqual(['p0', 'p1', 'p2', 'p3', 'p4'].map((p) => `${p}@paging.test`));
    expect((await search({ q: 'paging marker', page: 4, size: 2 })).body.items).toEqual([]);
  });

  it('puts the latest first on the Sent tab', async () => {
    const campaign = await createTestCampaign(alice.id, sender.id, {
      subject: 'Sent order',
      totalRecipients: 3,
    });
    const rows = await insertEmails(campaign, 3, (i) => ({
      recipient: `s${i}@sent.test`,
      status: 'sent',
      scheduledAt: new Date(Date.UTC(2031, 0, 1, 0, i)),
    }));
    await indexEmails(
      rows.map((r) => r.id),
      { refresh: true },
    );

    const res = await search({ q: 'sent order', tab: 'sent' });
    expect(recipientsOf(res)).toEqual(['s2@sent.test', 's1@sent.test', 's0@sent.test']);
  });

  it('ranks a subject match above a body-only match', async () => {
    const campaign = await createTestCampaign(alice.id, sender.id, {
      subject: 'Unrelated title',
      body: 'We should talk about the zeppelin project',
      totalRecipients: 1,
    });
    const [bodyOnly] = await insertEmails(campaign, 1, () => ({ recipient: 'body@rank.test' }));
    const titled = await createTestCampaign(alice.id, sender.id, {
      subject: 'Zeppelin update',
      body: 'Nothing here',
      totalRecipients: 1,
    });
    const [subjectMatch] = await insertEmails(titled, 1, () => ({
      recipient: 'subject@rank.test',
    }));
    await indexEmails([bodyOnly!.id, subjectMatch!.id], { refresh: true });

    const res = await search({ q: 'zeppelin' });
    expect(recipientsOf(res)).toEqual(['subject@rank.test', 'body@rank.test']);
  });
});

describe('GET /api/emails/search: Postgres is the source of truth', () => {
  it('shows the current status even when the index has not caught up yet', async () => {
    const id = pricingRows[0]!.id;
    // Postgres moves on; the search index has not been told yet.
    await db
      .update(emails)
      .set({
        status: 'sent',
        sentAt: new Date(),
        previewUrl: 'https://ethereal.email/message/abc',
        updatedAt: new Date(),
      })
      .where(eq(emails.id, id));

    const res = await search({ q: 'dave@acme', tab: 'scheduled' }); // the stale index still says scheduled
    const hit = res.body.items.find((i: { id: string }) => i.id === id);
    expect(hit).toMatchObject({
      status: 'sent',
      previewUrl: 'https://ethereal.email/message/abc',
    });
    expect(hit.sentAt).toEqual(expect.any(String));
  });

  it('skips an email that was deleted after it was indexed, without failing', async () => {
    await db.delete(emails).where(eq(emails.id, hiringRows[0]!.id));
    const res = await search({ q: 'alice.johnson' });
    expect(res.status).toBe(200);
    expect(res.body.items).toEqual([]);
  });
});

describe('GET /api/emails/search: when Elasticsearch has problems', () => {
  it('creates a missing index and answers with an empty result', async () => {
    await es.indices.delete({ index: env.ES_EMAILS_INDEX });
    const res = await search({ q: 'acme' });
    expect(res.status).toBe(200);
    expect(res.body.total).toBe(0);
    expect(await es.indices.exists({ index: env.ES_EMAILS_INDEX })).toBe(true);
  });

  it('answers 503 SEARCH_UNAVAILABLE (and says sending is unaffected) when it is unreachable', async () => {
    const dead = new Client({ node: 'http://localhost:1', maxRetries: 0, requestTimeout: 500 });
    const err = await searchEmails(
      { userId: alice.id, q: 'acme', tab: 'scheduled', page: 1, size: 20 },
      dead,
    ).catch((e: unknown) => e);
    await dead.close();

    expect(err).toBeInstanceOf(AppError);
    expect(err).toMatchObject({
      status: 503,
      code: 'SEARCH_UNAVAILABLE',
      message: expect.stringContaining('not affected'),
    });
  });
});

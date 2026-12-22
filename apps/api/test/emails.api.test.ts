import type { EmailDetail, EmailRow, Paginated } from '@reachinbox/shared';
import { sql } from 'drizzle-orm';
import request from 'supertest';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { env } from '../src/config/env.js';
import { type Campaign, type Email, type Sender, type User } from '../src/db/schema.js';
import { buildTimeline, decodeCursor, encodeCursor } from '../src/modules/emails/queries.js';
import {
  closeTestQueues,
  createTestCampaign,
  createTestSender,
  createTestUser,
  insertEmails,
  resetDatabase,
  sessionCookieFor,
} from './helpers.js';

const app = createApp();

let alice: User;
let bob: User;
let cookie: string;
let sender: Sender;
let campaign: Campaign;

const get = (path: string, who = cookie) => request(app).get(path).set('Cookie', who);

beforeEach(async () => {
  await resetDatabase();
  alice = await createTestUser();
  bob = await createTestUser();
  cookie = await sessionCookieFor(alice.id);
  sender = await createTestSender({ label: 'Ethereal 1' });
  campaign = await createTestCampaign(alice.id, sender.id, {
    subject: 'Hello there',
    body: 'First line.\n\n  Second   line with   spaces.\n' + 'x'.repeat(400),
  });
});

afterAll(async () => {
  await resetDatabase();
  await closeTestQueues();
});

const at = (minutes: number) => new Date(Date.UTC(2031, 0, 1, 12, minutes));

describe('GET /api/emails (the lists)', () => {
  it('needs a session', async () => {
    const res = await request(app).get('/api/emails');
    expect(res.status).toBe(401);
  });

  it('defaults to the Scheduled tab, soonest first, and shows each row as the dashboard needs it', async () => {
    const rows = await insertEmails(campaign, 3, (i) => ({
      recipient: `r${i}@list.test`,
      scheduledAt: at(30 - i * 10), // inserted latest-first
      originalScheduledAt: at(30 - i * 10),
    }));

    const res = await get('/api/emails');

    expect(res.status).toBe(200);
    const body = res.body as Paginated<EmailRow>;
    expect(body.items.map((i) => i.recipient)).toEqual([
      'r2@list.test',
      'r1@list.test',
      'r0@list.test',
    ]);
    expect(body.nextCursor).toBeNull();
    expect(body.items[0]).toMatchObject({
      id: rows[2]!.id,
      campaignId: campaign.id,
      subject: 'Hello there',
      senderEmail: sender.email,
      status: 'scheduled',
      sentAt: null,
      lastError: null,
      previewUrl: null,
    });
    expect(body.items[0]).not.toHaveProperty('body');
  });

  it('gives a one-line body preview, with whitespace collapsed and cut to 160 characters', async () => {
    await insertEmails(campaign, 1);
    const preview = ((await get('/api/emails')).body as Paginated<EmailRow>).items[0]!.bodyPreview;
    expect(preview.startsWith('First line. Second line with spaces. xxx')).toBe(true);
    expect(preview).not.toMatch(/\s{2}|\n/);
    expect(preview.length).toBe(160);
  });

  it('Scheduled holds scheduled, deferred and sending. Sent holds sent and failed, latest first', async () => {
    const statuses = ['scheduled', 'deferred', 'sending', 'sent', 'failed', 'sent'] as const;
    await insertEmails(campaign, 6, (i) => ({
      recipient: `${i}-${statuses[i]}@tabs.test`,
      status: statuses[i]!,
      scheduledAt: at(i),
      originalScheduledAt: at(i),
      sentAt: statuses[i] === 'sent' ? at(100 + i) : null,
      updatedAt: at(50 + i),
    }));

    const scheduled = (await get('/api/emails?tab=scheduled')).body as Paginated<EmailRow>;
    expect(scheduled.items.map((i) => i.recipient)).toEqual([
      '0-scheduled@tabs.test',
      '1-deferred@tabs.test',
      '2-sending@tabs.test',
    ]);

    const sent = (await get('/api/emails?tab=sent')).body as Paginated<EmailRow>;
    // sent at 103 and 105, failed (no sent time) uses its updated time 54: newest first.
    expect(sent.items.map((i) => i.recipient)).toEqual([
      '5-sent@tabs.test',
      '3-sent@tabs.test',
      '4-failed@tabs.test',
    ]);
  });

  it("never shows another user's emails", async () => {
    await insertEmails(campaign, 2);
    const bobsCampaign = await createTestCampaign(bob.id, sender.id);
    await insertEmails(bobsCampaign, 3);

    expect(((await get('/api/emails')).body as Paginated<EmailRow>).items).toHaveLength(2);
    const bobs = await get('/api/emails', await sessionCookieFor(bob.id));
    expect((bobs.body as Paginated<EmailRow>).items).toHaveLength(3);
  });

  it('is empty, not an error, for a user with no emails', async () => {
    const res = await get('/api/emails?tab=sent');
    expect(res.body).toEqual({ items: [], nextCursor: null });
  });

  describe('paging', () => {
    const pageThrough = async (tab: 'scheduled' | 'sent', limit: number) => {
      const seen: string[] = [];
      let cursor: string | null = null;
      for (let i = 0; i < 50; i += 1) {
        const q: string = `/api/emails?tab=${tab}&limit=${limit}${cursor ? `&cursor=${cursor}` : ''}`;
        const body = (await get(q)).body as Paginated<EmailRow>;
        seen.push(...body.items.map((x) => x.id));
        cursor = body.nextCursor;
        if (!cursor) return seen;
      }
      throw new Error('paging did not end');
    };

    it('walks the whole Scheduled list once, in order', async () => {
      const rows = await insertEmails(campaign, 11, (i) => ({
        scheduledAt: at(i),
        originalScheduledAt: at(i),
      }));
      expect(await pageThrough('scheduled', 4)).toEqual(rows.map((r) => r.id));
    });

    it('does not repeat or skip rows that share the exact same time', async () => {
      const rows = await insertEmails(campaign, 9, () => ({
        scheduledAt: at(5),
        originalScheduledAt: at(5),
      }));
      const seen = await pageThrough('scheduled', 2);
      expect(seen).toHaveLength(9);
      expect(new Set(seen).size).toBe(9);
      expect([...seen].sort()).toEqual(rows.map((r) => r.id).sort());
    });

    it('is exact to the microsecond (a millisecond cursor would repeat a row)', async () => {
      // Postgres keeps microseconds. These two differ only below the millisecond.
      await insertEmails(campaign, 3, (i) => ({
        status: 'sent',
        sentAt:
          sql`'2031-01-01 12:00:00.123456+00'::timestamptz + ${i} * interval '1 microsecond'` as never,
      }));
      const seen = await pageThrough('sent', 1);
      expect(seen).toHaveLength(3);
      expect(new Set(seen).size).toBe(3);
    });

    it('walks the Sent list newest first, including failed emails', async () => {
      const rows = await insertEmails(campaign, 7, (i) => ({
        status: i % 3 === 0 ? 'failed' : 'sent',
        sentAt: i % 3 === 0 ? null : at(i),
        updatedAt: at(i),
      }));
      const expected = [...rows].reverse().map((r) => r.id); // times rise with i, so reverse
      expect(await pageThrough('sent', 3)).toEqual(expected);
    });

    it('is stable when a row is added while someone is scrolling', async () => {
      await insertEmails(campaign, 6, (i) => ({
        scheduledAt: at(10 + i),
        originalScheduledAt: at(10 + i),
      }));
      const first = (await get('/api/emails?limit=3')).body as Paginated<EmailRow>;
      await insertEmails(campaign, 1, () => ({ scheduledAt: at(1), originalScheduledAt: at(1) }));
      const second = (await get(`/api/emails?limit=3&cursor=${first.nextCursor}`))
        .body as Paginated<EmailRow>;
      expect(second.items.map((i) => i.id)).not.toContain(first.items[0]!.id);
      expect(second.items).toHaveLength(3); // the new row sorts before the cursor, so it is not in later pages
    });

    it('stops with nextCursor null exactly when the list ends', async () => {
      await insertEmails(campaign, 4);
      const full = (await get('/api/emails?limit=4')).body as Paginated<EmailRow>;
      expect(full.items).toHaveLength(4);
      expect(full.nextCursor).toBeNull();
      expect(((await get('/api/emails?limit=3')).body as Paginated<EmailRow>).nextCursor).toEqual(
        expect.any(String),
      );
    });
  });

  describe('validation', () => {
    it.each([
      ['an unknown tab', '?tab=archive'],
      ['limit 0', '?limit=0'],
      ['a limit over the maximum', `?limit=${env.LIST_MAX_PAGE_SIZE + 1}`],
      ['a fractional limit', '?limit=2.5'],
      ['a garbled cursor', '?cursor=not-a-cursor'],
      [
        'a cursor with the wrong shape',
        `?cursor=${Buffer.from('{"k":"x","id":"y"}').toString('base64url')}`,
      ],
    ])('answers 400 VALIDATION_ERROR for %s', async (_name, query) => {
      const res = await get(`/api/emails${query}`);
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('VALIDATION_ERROR');
    });

    it('accepts the maximum limit', async () => {
      expect((await get(`/api/emails?limit=${env.LIST_MAX_PAGE_SIZE}`)).status).toBe(200);
    });
  });
});

describe('cursor encoding', () => {
  it('round trips', () => {
    const cursor = { k: '2031-01-01T12:00:00.123456Z', id: '11111111-1111-4111-8111-111111111111' };
    expect(decodeCursor(encodeCursor(cursor))).toEqual(cursor);
  });
});

describe('GET /api/emails/counts', () => {
  it('counts for the sidebar badges, per user', async () => {
    const statuses = [
      'scheduled',
      'scheduled',
      'deferred',
      'sending',
      'sent',
      'sent',
      'sent',
      'failed',
    ] as const;
    await insertEmails(campaign, statuses.length, (i) => ({ status: statuses[i]! }));
    const bobsCampaign = await createTestCampaign(bob.id, sender.id);
    await insertEmails(bobsCampaign, 5);

    const res = await get('/api/emails/counts');

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ scheduled: 4, sent: 3, failed: 1, uncertain: 0 });
  });

  it('is all zeros for a fresh account, and needs a session', async () => {
    expect((await get('/api/emails/counts')).body).toEqual({
      scheduled: 0,
      sent: 0,
      failed: 0,
      uncertain: 0,
    });
    expect((await request(app).get('/api/emails/counts')).status).toBe(401);
  });
});

describe('GET /api/emails/:id', () => {
  it('returns the full email with its body, attempts and timeline', async () => {
    const [email] = await insertEmails(campaign, 1, () => ({
      status: 'sent',
      sentAt: at(20),
      attempts: 2,
      previewUrl: 'https://ethereal.email/message/abc',
      claimedAt: at(19),
    }));

    const res = await get(`/api/emails/${email!.id}`);

    expect(res.status).toBe(200);
    const detail = res.body as EmailDetail;
    expect(detail).toMatchObject({
      id: email!.id,
      subject: 'Hello there',
      status: 'sent',
      attempts: 2,
      senderEmail: sender.email,
      senderLabel: 'Ethereal 1',
      previewUrl: 'https://ethereal.email/message/abc',
      body: campaign.body,
    });
    expect(detail.timeline.map((t) => t.kind)).toEqual(['scheduled', 'sending', 'sent']);
  });

  it("is 404 for another user's email, an unknown id and a malformed id", async () => {
    const bobsCampaign = await createTestCampaign(bob.id, sender.id);
    const [bobs] = await insertEmails(bobsCampaign, 1);
    expect((await get(`/api/emails/${bobs!.id}`)).status).toBe(404);
    expect((await get('/api/emails/11111111-1111-4111-8111-111111111111')).status).toBe(404);
    const malformed = await get('/api/emails/not-a-uuid');
    expect(malformed.status).toBe(404);
    expect(malformed.body.error.code).toBe('NOT_FOUND');
  });

  it('does not swallow /search or /counts', async () => {
    expect((await get('/api/emails/counts')).status).toBe(200);
    expect((await get('/api/emails/search?q=zz')).status).toBe(200);
  });
});

describe('buildTimeline', () => {
  const base = (over: Partial<Email> = {}): Email =>
    ({
      scheduledAt: at(10),
      originalScheduledAt: at(10),
      claimedAt: null,
      sentAt: null,
      updatedAt: at(11),
      lastError: null,
      status: 'scheduled',
      ...over,
    }) as Email;

  it('a waiting email has one step: when it is planned for', () => {
    expect(buildTimeline(base())).toEqual([{ kind: 'scheduled', at: at(10).toISOString() }]);
  });

  it('shows where the hourly limit moved it from and to', () => {
    expect(buildTimeline(base({ status: 'deferred', scheduledAt: at(70) }))).toEqual([
      { kind: 'scheduled', at: at(10).toISOString() },
      { kind: 'deferred', at: at(70).toISOString(), from: at(10).toISOString() },
    ]);
  });

  it('a failed email ends with its error', () => {
    const events = buildTimeline(
      base({ status: 'failed', claimedAt: at(12), lastError: '550 mailbox full' }),
    );
    expect(events.at(-1)).toEqual({
      kind: 'failed',
      at: at(11).toISOString(),
      detail: '550 mailbox full',
    });
  });

  it('an email that is retrying (back to scheduled with an error) does not claim to have failed', () => {
    const events = buildTimeline(
      base({ status: 'scheduled', claimedAt: at(12), lastError: 'timeout' }),
    );
    expect(events.map((e) => e.kind)).toEqual(['scheduled', 'sending']);
  });
});

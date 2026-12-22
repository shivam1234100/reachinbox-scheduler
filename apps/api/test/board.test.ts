import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { closeTestQueues, createTestUser, resetDatabase, sessionCookieFor } from './helpers.js';

const app = createApp();
/** An admin's session. */
let cookie: string;
/** A signed-in user who is not an admin. */
let userCookie: string;

beforeAll(async () => {
  await resetDatabase();
  cookie = await sessionCookieFor((await createTestUser({ role: 'admin' })).id);
  userCookie = await sessionCookieFor((await createTestUser()).id);
});

afterAll(async () => {
  await resetDatabase();
  await closeTestQueues();
});

describe('Bull Board at /admin/queues', () => {
  it('is behind login: API-style requests get the 401 JSON', async () => {
    const res = await request(app).get('/admin/queues').set('Accept', 'application/json');
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('UNAUTHORIZED');
  });

  it('sends a browser without a session to the login page', async () => {
    const res = await request(app).get('/admin/queues').set('Accept', 'text/html');
    expect(res.status).toBe(302);
    expect(res.headers.location).toBe('http://localhost:5173/login');
  });

  it('refuses a signed-in user who is not an admin: 403 JSON for API calls', async () => {
    const res = await request(app).get('/admin/queues/api/queues').set('Cookie', userCookie);
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('FORBIDDEN');
  });

  it('shows a non-admin browser a short "admins only" page instead of the board', async () => {
    const res = await request(app)
      .get('/admin/queues')
      .set('Cookie', userCookie)
      .set('Accept', 'text/html');
    expect(res.status).toBe(403);
    expect(res.text).toContain('Admins only');
    expect(res.text).not.toContain('ReachInbox Queues');
  });

  it('cannot be used by a non-admin to change jobs', async () => {
    const res = await request(app)
      .put('/admin/queues/api/queues/email-send/clean/failed')
      .set('Cookie', userCookie);
    expect(res.status).toBe(403);
  });

  it('serves the dashboard to an admin', async () => {
    const res = await request(app)
      .get('/admin/queues')
      .set('Cookie', cookie)
      .set('Accept', 'text/html');
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/html/);
    expect(res.text).toContain('ReachInbox Queues');
  });

  it('lists the email-send queue through its API', async () => {
    const res = await request(app).get('/admin/queues/api/queues').set('Cookie', cookie);
    expect(res.status).toBe(200);
    expect(JSON.stringify(res.body)).toContain('email-send');
  });

  it('lists all four queues: email-send, maintenance, notifications and search-index', async () => {
    const res = await request(app).get('/admin/queues/api/queues').set('Cookie', cookie);
    const names = (res.body.queues as Array<{ name: string }>).map((q) => q.name).sort();
    expect(names).toEqual(['email-send', 'maintenance', 'notifications', 'search-index']);
  });

  it('keeps the strict Content-Security-Policy off the board only', async () => {
    const board = await request(app).get('/admin/queues').set('Cookie', cookie);
    expect(board.headers['content-security-policy']).toBeUndefined();

    const api = await request(app).get('/health');
    expect(api.headers['content-security-policy']).toBeDefined();
  });
});

describe('GET /metrics', () => {
  const token = 'test-metrics-token-0123456789abcdef';

  it('is closed without credentials', async () => {
    expect((await request(app).get('/metrics')).status).toBe(401);
  });

  it('is closed to a non-admin session and to a wrong token', async () => {
    expect((await request(app).get('/metrics').set('Cookie', userCookie)).status).toBe(403);
    const wrong = await request(app).get('/metrics').set('Authorization', `Bearer ${token}x`);
    expect(wrong.status).toBe(401);
  });

  it('serves Prometheus text to a scraper with METRICS_TOKEN', async () => {
    const res = await request(app).get('/metrics').set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/^text\/plain/);
    expect(res.text).toContain('# TYPE reachinbox_queue_jobs gauge');
    expect(res.text).toMatch(/reachinbox_queue_jobs\{queue="email-send",state="delayed"\} \d+/);
    expect(res.text).toMatch(/reachinbox_emails\{status="uncertain"\} \d+/);
    expect(res.text).toMatch(/reachinbox_outbox_pending \d+/);
    expect(res.text).toMatch(/reachinbox_emails_overdue \d+/);
  });

  it('serves an admin session too', async () => {
    expect((await request(app).get('/metrics').set('Cookie', cookie)).status).toBe(200);
  });
});

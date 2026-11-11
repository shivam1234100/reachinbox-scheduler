import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { closeTestQueues, createTestUser, resetDatabase, sessionCookieFor } from './helpers.js';

const app = createApp();
let cookie: string;

beforeAll(async () => {
  await resetDatabase();
  cookie = await sessionCookieFor((await createTestUser()).id);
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

  it('serves the dashboard to a signed-in user', async () => {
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

  it('lists all three queues: email-send, notifications and search-index', async () => {
    const res = await request(app).get('/admin/queues/api/queues').set('Cookie', cookie);
    const names = (res.body.queues as Array<{ name: string }>).map((q) => q.name).sort();
    expect(names).toEqual(['email-send', 'notifications', 'search-index']);
  });

  it('keeps the strict Content-Security-Policy off the board only', async () => {
    const board = await request(app).get('/admin/queues').set('Cookie', cookie);
    expect(board.headers['content-security-policy']).toBeUndefined();

    const api = await request(app).get('/health');
    expect(api.headers['content-security-policy']).toBeDefined();
  });
});

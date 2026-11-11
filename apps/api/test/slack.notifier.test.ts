import { eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { env } from '../src/config/env.js';
import { db } from '../src/db/client.js';
import { notificationLog, slackConnections } from '../src/db/schema.js';
import { redis } from '../src/lib/redis.js';
import { redisKey } from '../src/lib/redisKeys.js';
import { completeInstall } from '../src/modules/slack/oauth.js';
import {
  alertScope,
  createNotificationProcessor,
  deliverToUser,
  enqueueRateLimitAlert,
} from '../src/modules/slack/notifier.js';
import { deleteConnection, findConnection } from '../src/modules/slack/repo.js';
import { SlackDeliveryError } from '../src/modules/slack/webhook.js';
import { getNotificationQueue, type RateLimitAlertData } from '../src/queues/notificationQueue.js';
import type { LimitReached } from '../src/workers/email.worker.js';
import {
  closeTestQueues,
  createTestCampaign,
  createTestSender,
  createTestUser,
  insertEmails,
  resetDatabase,
  resetQueue,
  resetRedisKeys,
} from './helpers.js';
import { closedPortUrl, connectSlack, startWebhookStub, type WebhookStub } from './slackStub.js';

let userId: string;
let stub: WebhookStub;

beforeEach(async () => {
  await resetDatabase();
  await resetQueue();
  await resetRedisKeys();
  userId = (await createTestUser()).id;
  stub = await startWebhookStub();
});

afterEach(async () => {
  await stub.close();
});

afterAll(async () => {
  await resetQueue();
  await resetRedisKeys();
  await resetDatabase();
  await closeTestQueues();
});

const message = { text: 'hello slack' };
const status = async () => (await findConnection(userId))?.status;

describe('deliverToUser: no connection is not an error', () => {
  it('skips quietly when the user never connected Slack', async () => {
    expect(await deliverToUser(userId, message)).toEqual({
      status: 'skipped',
      reason: 'not-connected',
    });
    expect(stub.requests).toHaveLength(0);
  });

  it('skips a revoked connection too, without posting', async () => {
    await connectSlack(userId, stub.url);
    await db
      .update(slackConnections)
      .set({ status: 'revoked' })
      .where(eq(slackConnections.userId, userId));
    expect(await deliverToUser(userId, message)).toEqual({
      status: 'skipped',
      reason: 'not-connected',
    });
    expect(stub.requests).toHaveLength(0);
  });
});

describe('deliverToUser: posting to the webhook', () => {
  it('posts the message as JSON to the decrypted webhook URL', async () => {
    await connectSlack(userId, stub.url);
    const result = await deliverToUser(userId, { text: 'fallback', blocks: [{ type: 'divider' }] });

    expect(result).toEqual({ status: 'delivered' });
    expect(stub.requests).toHaveLength(1);
    expect(stub.requests[0]).toEqual({
      path: '/services/T0000/B0000/stub-secret-path',
      body: { text: 'fallback', blocks: [{ type: 'divider' }] },
    });
  });

  it('stores the webhook URL and the token encrypted, never in the clear', async () => {
    await connectSlack(userId, stub.url, { accessToken: 'xoxb-super-secret' });
    const row = await findConnection(userId);
    expect(row!.webhookUrlEnc.startsWith('v1:')).toBe(true);
    expect(row!.accessTokenEnc.startsWith('v1:')).toBe(true);
    expect(JSON.stringify(row)).not.toContain('stub-secret-path');
    expect(JSON.stringify(row)).not.toContain('xoxb-super-secret');
  });

  it.each([
    [404, 'no_service'],
    [404, 'channel_not_found'],
    [403, 'action_prohibited'],
  ])('a %i %s reply marks the connection revoked and does NOT throw', async (code, body) => {
    await connectSlack(userId, stub.url);
    stub.reply({ status: code, body });

    const result = await deliverToUser(userId, message);

    expect(result.status).toBe('revoked');
    expect(await status()).toBe('revoked');
    expect(stub.requests).toHaveLength(1); // and it did not try again
  });

  it('a server error throws so BullMQ can retry, and leaves the connection alone', async () => {
    await connectSlack(userId, stub.url);
    stub.reply({ status: 500, body: 'rollup_error' });

    await expect(deliverToUser(userId, message)).rejects.toBeInstanceOf(SlackDeliveryError);
    expect(await status()).toBe('active');
  });

  it('an unreachable Slack throws a retryable error that does not leak the webhook URL', async () => {
    const url = await closedPortUrl();
    await connectSlack(userId, url);

    const error = await deliverToUser(userId, message).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(SlackDeliveryError);
    expect((error as Error).message).not.toContain('stub-secret-path');
    expect(await status()).toBe('active');
  });

  it('refuses to post to a URL that is not allowed and revokes the connection', async () => {
    await connectSlack(userId, 'ftp://example.test/hook');
    expect((await deliverToUser(userId, message)).status).toBe('revoked');
    expect(await status()).toBe('revoked');
  });
});

describe('disconnect and reconnect take effect with no restart', () => {
  it('after a disconnect nothing is sent; after reconnecting it works again', async () => {
    await connectSlack(userId, stub.url);
    expect((await deliverToUser(userId, message)).status).toBe('delivered');

    await deleteConnection(userId); // the user clicked Disconnect
    expect((await deliverToUser(userId, message)).status).toBe('skipped');
    expect(stub.requests).toHaveLength(1);

    await connectSlack(userId, stub.url); // ...and connected again, possibly another channel
    expect((await deliverToUser(userId, message)).status).toBe('delivered');
    expect(stub.requests).toHaveLength(2);
  });

  it('a revoked connection comes back to life when the user reconnects', async () => {
    await connectSlack(userId, stub.url);
    stub.reply({ status: 404, body: 'no_service' });
    await deliverToUser(userId, message);
    expect(await status()).toBe('revoked');

    const fresh = await startWebhookStub();
    try {
      await connectSlack(userId, fresh.url, { channel: '#new-channel' });
      expect(await status()).toBe('active');
      expect((await deliverToUser(userId, message)).status).toBe('delivered');
      expect(fresh.requests).toHaveLength(1);
    } finally {
      await fresh.close();
    }
  });

  it('there is only ever one connection per user: connecting again replaces it', async () => {
    await connectSlack(userId, stub.url, { channel: '#one' });
    await connectSlack(userId, stub.url, { channel: '#two' });
    const rows = await db.select().from(slackConnections);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.channel).toBe('#two');
  });
});

describe('completeInstall (what happens after Slack answers the OAuth code exchange)', () => {
  // The same shape Slack documents for oauth.v2.access with the incoming-webhook scope.
  const reply = (webhookUrl: string) => ({
    ok: true,
    access_token: 'xoxb-from-slack',
    scope: 'incoming-webhook',
    team: { id: 'T123', name: 'Acme' },
    incoming_webhook: { url: webhookUrl, channel: '#email-alerts', channel_id: 'C123' },
    some_field_we_do_not_use: true,
  });

  it('saves the connection encrypted and posts "connected" to the channel', async () => {
    const connection = await completeInstall(userId, reply(stub.url));

    expect(connection).toMatchObject({
      teamId: 'T123',
      teamName: 'Acme',
      channel: '#email-alerts',
      status: 'active',
    });
    expect(stub.requests).toHaveLength(1);
    expect(stub.requests[0]!.body).toEqual({
      text: '✅ ReachInbox Scheduler connected to #email-alerts',
    });
  });

  it('still connects when the welcome message fails (the webhook can be fixed later)', async () => {
    stub.reply({ status: 500, body: 'rollup_error' });
    await completeInstall(userId, reply(stub.url));
    expect(await status()).toBe('active');
  });

  it.each([
    ['a reply Slack marked not ok', { ok: false, error: 'invalid_code' }],
    ['no webhook (wrong scope)', { ok: true, access_token: 'x', team: { id: 'T' } }],
    [
      'a webhook that is not a URL',
      {
        ok: true,
        access_token: 'x',
        team: { id: 'T' },
        incoming_webhook: { url: 'nope', channel: '#c', channel_id: 'C' },
      },
    ],
  ])('rejects %s and saves nothing', async (_name, bad) => {
    await expect(completeInstall(userId, bad)).rejects.toThrow();
    expect(await findConnection(userId)).toBeUndefined();
  });
});

const limitInfo = (over: Partial<LimitReached> = {}): LimitReached => ({
  userId,
  campaignId: 'campaign-1',
  campaignSubject: 'Subject',
  senderId: 'sender-1',
  senderEmail: 'a@ethereal.email',
  window: 100,
  limit: 5,
  limitKind: 'sender',
  deferred: true,
  ...over,
});

describe('enqueueRateLimitAlert: exactly one alert per limit per window', () => {
  it('queues one job however many emails run into the same limit', async () => {
    const results = await Promise.all(
      Array.from({ length: 25 }, () => enqueueRateLimitAlert(redis, limitInfo())),
    );

    expect(results.filter(Boolean)).toHaveLength(1);
    const counts = await getNotificationQueue().getJobCounts();
    expect(counts.waiting + counts.delayed).toBe(1);
  });

  it('queues the data the alert needs, under a deterministic job id', async () => {
    await enqueueRateLimitAlert(redis, limitInfo());
    const job = await getNotificationQueue().getJob(`slack-rl-${userId}-sender-1-100`);

    expect(job!.name).toBe('slack.rateLimitHit');
    expect(job!.data).toEqual({
      userId,
      campaignId: 'campaign-1',
      campaignSubject: 'Subject',
      senderId: 'sender-1',
      senderEmail: 'a@ethereal.email',
      window: 100,
      limit: 5,
      limitKind: 'sender',
    } satisfies RateLimitAlertData);
    expect(job!.opts.attempts).toBe(3); // NOTIFICATION_JOB_ATTEMPTS in the test config
  });

  it('a new window gets its own alert', async () => {
    expect(await enqueueRateLimitAlert(redis, limitInfo({ window: 100 }))).toBe(true);
    expect(await enqueueRateLimitAlert(redis, limitInfo({ window: 101 }))).toBe(true);
    expect(await enqueueRateLimitAlert(redis, limitInfo({ window: 101 }))).toBe(false);
  });

  it('sender limits alert once per SENDER and window', async () => {
    expect(await enqueueRateLimitAlert(redis, limitInfo({ senderId: 'a' }))).toBe(true);
    expect(await enqueueRateLimitAlert(redis, limitInfo({ senderId: 'b' }))).toBe(true);
    expect(await enqueueRateLimitAlert(redis, limitInfo({ senderId: 'a' }))).toBe(false);
  });

  it('a campaign limit alerts once per CAMPAIGN and window, not once per sender', async () => {
    const hit = (senderId: string) =>
      enqueueRateLimitAlert(redis, limitInfo({ limitKind: 'campaign', senderId }));
    expect(await hit('a')).toBe(true);
    expect(await hit('b')).toBe(false);
    expect(await hit('c')).toBe(false);
  });

  it('keeps users apart: someone else hitting the same window is a different alert', async () => {
    const other = (await createTestUser()).id;
    expect(await enqueueRateLimitAlert(redis, limitInfo())).toBe(true);
    expect(await enqueueRateLimitAlert(redis, limitInfo({ userId: other }))).toBe(true);
  });

  it('the dedupe flag expires on its own, after two windows', async () => {
    await enqueueRateLimitAlert(redis, limitInfo());
    const ttl = await redis.ttl(redisKey('slack', 'notified', userId, 'sender-1', '100'));
    expect(ttl).toBeGreaterThan(0);
    expect(ttl).toBeLessThanOrEqual(2 * env.RATE_LIMIT_WINDOW_SECONDS);
  });

  it('gives the flag back if queueing fails, so the next email can try again', async () => {
    const spy = vi
      .spyOn(getNotificationQueue(), 'add')
      .mockRejectedValueOnce(new Error('redis hiccup'));
    await expect(enqueueRateLimitAlert(redis, limitInfo())).rejects.toThrow('redis hiccup');
    spy.mockRestore();

    expect(await enqueueRateLimitAlert(redis, limitInfo())).toBe(true);
  });

  it('alertScope picks the sender or the campaign', () => {
    expect(alertScope({ limitKind: 'sender', senderId: 's', campaignId: 'c' })).toBe('s');
    expect(alertScope({ limitKind: 'campaign', senderId: 's', campaignId: 'c' })).toBe(
      'campaign-c',
    );
  });
});

describe('the notifications processor', () => {
  const alert = async (over: Partial<RateLimitAlertData> = {}): Promise<RateLimitAlertData> => {
    const sender = await createTestSender();
    const campaign = await createTestCampaign(userId, sender.id, { subject: 'Q1 hiring' });
    await insertEmails(campaign, 3, (i) => ({
      status: i === 0 ? 'sent' : i === 1 ? 'scheduled' : 'deferred',
    }));
    return {
      userId,
      campaignId: campaign.id,
      campaignSubject: 'Q1 hiring',
      senderId: sender.id,
      senderEmail: sender.email,
      window: 100,
      limit: 5,
      limitKind: 'sender',
      ...over,
    };
  };
  const job = (data: RateLimitAlertData, attemptsMade = 0) => ({
    name: 'slack.rateLimitHit',
    data,
    attemptsMade,
    opts: { attempts: 3 },
  });
  const log = () => db.select().from(notificationLog).where(eq(notificationLog.userId, userId));

  it('with no Slack connection it finishes successfully: no throw, no retry, nothing sent', async () => {
    const process = createNotificationProcessor();
    expect(await process(job(await alert()))).toBe('skipped');
    expect(stub.requests).toHaveLength(0);
    expect(await log()).toMatchObject([
      { delivered: false, error: 'skipped: slack not connected' },
    ]);
  });

  it('delivers the alert with the live backlog count and records it', async () => {
    await connectSlack(userId, stub.url);
    const process = createNotificationProcessor();

    expect(await process(job(await alert()))).toBe('delivered');

    expect(stub.requests).toHaveLength(1);
    const body = JSON.stringify(stub.requests[0]!.body);
    expect(body).toContain('Hourly sending limit reached');
    expect(body).toContain('2 emails pending'); // 1 scheduled + 1 deferred; the sent one is not pending
    expect(await log()).toMatchObject([
      { type: 'slack.rateLimitHit', delivered: true, error: null },
    ]);
  });

  it('a dead webhook marks the connection revoked, finishes, and is not retried', async () => {
    await connectSlack(userId, stub.url);
    stub.reply({ status: 404, body: 'no_service' });
    const process = createNotificationProcessor();

    expect(await process(job(await alert()))).toBe('revoked');

    expect(await status()).toBe('revoked');
    expect(stub.requests).toHaveLength(1);
    expect((await log())[0]!.error).toContain('no_service');
  });

  it('a temporary failure throws so BullMQ retries, and is logged only when it finally gives up', async () => {
    await connectSlack(userId, stub.url);
    stub.reply({ status: 500, body: 'rollup_error' });
    const process = createNotificationProcessor();
    const data = await alert();

    await expect(process(job(data, 0))).rejects.toThrow();
    expect(await log()).toHaveLength(0); // still has attempts left

    await expect(process(job(data, 2))).rejects.toThrow(); // the third and last attempt
    expect(await log()).toMatchObject([{ delivered: false }]);
    expect((await log())[0]!.error).toContain('gave up');
  });

  it('ignores a job name it does not know', async () => {
    const process = createNotificationProcessor();
    expect(await process({ ...job(await alert()), name: 'something.else' })).toBe('skipped');
    expect(stub.requests).toHaveLength(0);
  });

  it('never writes the webhook URL or the token into the log table', async () => {
    await connectSlack(userId, stub.url, { accessToken: 'xoxb-never-log-me' });
    await createNotificationProcessor()(job(await alert()));
    const text = JSON.stringify(await log());
    expect(text).not.toContain('stub-secret-path');
    expect(text).not.toContain('xoxb-never-log-me');
  });
});

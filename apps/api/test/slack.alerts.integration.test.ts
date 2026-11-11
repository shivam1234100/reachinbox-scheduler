import { eq } from 'drizzle-orm';
import nodemailer from 'nodemailer';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { env } from '../src/config/env.js';
import { db } from '../src/db/client.js';
import { emails, notificationLog } from '../src/db/schema.js';
import { createMailer, type MailTransport } from '../src/lib/mailer.js';
import { redis } from '../src/lib/redis.js';
import { createCampaign } from '../src/modules/campaigns/service.js';
import { enqueueRateLimitAlert } from '../src/modules/slack/notifier.js';
import type { LimitReached } from '../src/workers/email.worker.js';
import { deleteConnection } from '../src/modules/slack/repo.js';
import { getNotificationQueue } from '../src/queues/notificationQueue.js';
import { createEmailWorker, type EmailWorkerHandle } from '../src/workers/email.worker.js';
import {
  createNotificationWorker,
  type NotificationWorkerHandle,
} from '../src/workers/notification.worker.js';
import {
  closeTestQueues,
  createTestSender,
  createTestUser,
  resetDatabase,
  resetQueue,
  resetRedisKeys,
  waitFor,
} from './helpers.js';
import { connectSlack, startWebhookStub, type WebhookStub } from './slackStub.js';

/**
 * The Phase 4 acceptance criteria, with REAL email and notification workers running the whole
 * time (nothing is restarted between the phases):
 *   1. hitting the limit sends exactly one alert per window
 *   2. after disconnecting, hitting the limit causes no crash and no message
 *   3. after reconnecting, alerts work again with no restart
 * Only the Slack webhook ENDPOINT is a local stand-in; the real Slack is checked live.
 */
const json = nodemailer.createTransport({ jsonTransport: true });
const transport: MailTransport = { sendMail: (m) => json.sendMail(m), close: () => {} };

/** Every time an email ran into the limit (a window filled, or an email was deferred). */
const triggers: LimitReached[] = [];
let userId: string;
let senderId: string;
let stub: WebhookStub;
let emailWorker: EmailWorkerHandle;
let notificationWorker: NotificationWorkerHandle;

beforeAll(async () => {
  await resetDatabase();
  await resetQueue();
  await resetRedisKeys();
  userId = (await createTestUser()).id;
  senderId = (await createTestSender()).id;
  stub = await startWebhookStub();
  await connectSlack(userId, stub.url);

  // Started ONCE. They are never restarted below.
  notificationWorker = createNotificationWorker();
  emailWorker = createEmailWorker({
    redis,
    mailer: createMailer(() => transport),
    onLimitReached: async (info) => {
      triggers.push(info);
      await enqueueRateLimitAlert(redis, info);
    },
  });
});

afterAll(async () => {
  await emailWorker.close();
  await notificationWorker.close();
  await stub.close();
  await resetQueue();
  await resetRedisKeys();
  await resetDatabase();
  await closeTestQueues();
});

/** 8 emails planned 1 s apart, 3 allowed per 4 s window, so every window overflows. */
async function runBatch(): Promise<string> {
  const { body } = await createCampaign(
    userId,
    {
      subject: 'Alerts',
      body: 'Body',
      senderMode: 'single',
      senderId,
      recipients: Array.from({ length: 8 }, (_, i) => `lead${i}@example.test`),
      startAt: new Date(),
      delayBetweenSeconds: 0,
      hourlyLimit: 3,
      duplicatesRemoved: 0,
    },
    null,
  );
  await waitFor(
    async () => {
      const rows = await db.select().from(emails).where(eq(emails.campaignId, body.campaignId));
      return rows.length === 8 && rows.every((r) => r.status === 'sent');
    },
    { timeoutMs: 60_000, intervalMs: 150, what: 'all 8 emails to be sent' },
  );
  return body.campaignId;
}

/** Every alert job has been handled (delivered, skipped or failed for good). */
async function waitForAlertsToSettle() {
  await waitFor(
    async () => {
      const c = await getNotificationQueue().getJobCounts('waiting', 'active', 'delayed');
      return c.waiting + c.active + c.delayed === 0;
    },
    { timeoutMs: 20_000, what: 'the notifications queue to drain' },
  );
}

const skippedCount = async () =>
  (await db.select().from(notificationLog).where(eq(notificationLog.userId, userId))).filter(
    (l) => l.error === 'skipped: slack not connected',
  ).length;
const windowOf = (request: WebhookStub['requests'][number]): string => {
  const text = JSON.stringify(request.body);
  return /Window:\*[^"]*?<!date\^(\d+)\^/.exec(text)![1]!;
};

describe('Slack alerts with real workers', () => {
  it('1. sends exactly one alert per window while Slack is connected', async () => {
    const campaignId = await runBatch();
    await waitForAlertsToSettle();

    // Several windows hit the limit, and every one produced exactly one message.
    const windows = stub.requests.map(windowOf);
    expect(windows.length).toBeGreaterThanOrEqual(2);
    expect(new Set(windows).size).toBe(windows.length); // never two alerts for one window
    // The limit was hit MANY more times than alerts were sent: the extra hits were suppressed.
    expect(triggers.length).toBeGreaterThan(windows.length);
    expect(new Set(triggers.map((t) => t.window)).size).toBe(windows.length); // one alert per hit window

    // The content is the spec's alert for a campaign limit, with the live backlog.
    const text = JSON.stringify(stub.requests[0]!.body);
    expect(text).toContain('Hourly sending limit reached');
    expect(text).toContain('Remaining emails were deferred, not dropped');
    expect(text).toContain('(campaign limit)');
    expect(text).toMatch(/\d+ emails of this campaign are still pending/);

    const log = await db.select().from(notificationLog).where(eq(notificationLog.userId, userId));
    expect(log.filter((l) => l.delivered)).toHaveLength(windows.length);
    expect(log.every((l) => l.windowKey.includes(campaignId))).toBe(true);
  }, 90_000);

  it('2. after disconnecting, hitting the limit crashes nothing and sends no message', async () => {
    const before = stub.requests.length;
    const triggersBefore = triggers.length;
    const skippedBefore = await skippedCount();
    await deleteConnection(userId); // the user clicked Disconnect

    await runBatch(); // every email still goes out, so the email worker is fine
    await waitForAlertsToSettle();

    expect(stub.requests).toHaveLength(before); // not one message
    expect(triggers.length - triggersBefore).toBeGreaterThanOrEqual(2); // the limit WAS hit...

    const counts = await getNotificationQueue().getJobCounts('failed', 'completed');
    expect(counts.failed).toBe(0); // ...and each alert finished quietly: no failures, no retry loop
    expect((await skippedCount()) - skippedBefore).toBeGreaterThanOrEqual(2); // each one recorded as skipped
  }, 90_000);

  it('3. after reconnecting, alerts work again with no restart', async () => {
    const before = stub.requests.length;
    await connectSlack(userId, stub.url, { channel: '#reconnected' }); // the OAuth callback does this

    await runBatch();
    await waitForAlertsToSettle();

    const fresh = stub.requests.slice(before);
    expect(fresh.length).toBeGreaterThanOrEqual(2);
    const windows = fresh.map(windowOf);
    expect(new Set(windows).size).toBe(windows.length);
    expect(env.RATE_LIMIT_WINDOW_SECONDS).toBe(4); // (windows really were short in this test)
  }, 90_000);
});

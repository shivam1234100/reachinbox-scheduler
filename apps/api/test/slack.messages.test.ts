import { describe, expect, it } from 'vitest';
import { slackConfigFrom } from '../src/config/env.schema.js';
import {
  buildConnectedMessage,
  buildRateLimitMessage,
  buildTestMessage,
  escapeMrkdwn,
} from '../src/modules/slack/messages.js';
import { classifyWebhookResponse, isAllowedWebhookUrl } from '../src/modules/slack/webhook.js';
import type { RateLimitAlertData } from '../src/queues/notificationQueue.js';
import { parseEnv } from '../src/config/env.schema.js';

const HOUR = 3600;
// 2026-11-11T10:00:00Z is window 490_000 + ... compute from the epoch so the maths is explicit
const WINDOW = Math.floor(Date.parse('2026-11-11T10:00:00Z') / 1000 / HOUR);
const START = WINDOW * HOUR; // 10:00 UTC
const END = START + HOUR; //   11:00 UTC
void START;

const data = (over: Partial<RateLimitAlertData> = {}): RateLimitAlertData => ({
  userId: 'u1',
  campaignId: 'c1',
  campaignSubject: 'Quick question about Q1 hiring',
  senderId: 's1',
  senderEmail: 'k2x9@ethereal.email',
  window: WINDOW,
  limit: 200,
  limitKind: 'sender',
  ...over,
});

const sectionText = (message: ReturnType<typeof buildRateLimitMessage>): string => {
  const section = (message.blocks as Array<{ type: string; text?: { text: string } }>).find(
    (b) => b.type === 'section',
  );
  return section!.text!.text;
};

describe('buildRateLimitMessage (spec 11.2)', () => {
  const RESUME_S = END; // 11:00 UTC
  const deferred = (over: Partial<RateLimitAlertData> = {}) =>
    data({ resumeAt: RESUME_S * 1000, ...over });

  it('has a header, a plain-text fallback and Block Kit blocks', () => {
    const message = buildRateLimitMessage(deferred(), { pending: 800, windowSeconds: HOUR });
    expect(message.text).toBe(
      'Hourly sending limit reached (200 per rolling hour, sender limit). Remaining emails were deferred, not dropped.',
    );
    expect(message.blocks).toHaveLength(2);
    expect(message.blocks![0]).toEqual({
      type: 'header',
      text: { type: 'plain_text', text: '⚠️ Hourly sending limit reached' },
    });
  });

  it('a sender-limit alert shows sender, the rolling limit, when sending resumes and the backlog', () => {
    const text = sectionText(
      buildRateLimitMessage(deferred(), { pending: 800, windowSeconds: HOUR }),
    );
    expect(text.split('\n')).toEqual([
      '*Sender:* k2x9@ethereal.email · *Limit:* 200 per rolling hour (sender limit)',
      `Remaining emails were deferred, not dropped. Next send at <!date^${RESUME_S}^{time}|11:00 UTC>.`,
      '*Campaign:* "Quick question about Q1 hiring" · 800 emails pending',
    ]);
  });

  it('without a resume time (the send that FILLED the limit) it says what happens next', () => {
    const text = sectionText(buildRateLimitMessage(data(), { pending: 5, windowSeconds: HOUR }));
    expect(text).toContain('Further emails wait until the rolling window frees a seat.');
  });

  it('a campaign-limit alert leads with the campaign, because every sender hits it together', () => {
    const text = sectionText(
      buildRateLimitMessage(deferred({ limitKind: 'campaign', limit: 5 }), {
        pending: 15,
        windowSeconds: HOUR,
      }),
    );
    const lines = text.split('\n');
    expect(lines[0]).toBe(
      '*Campaign:* "Quick question about Q1 hiring" · *Limit:* 5 per rolling hour (campaign limit)',
    );
    expect(lines.at(-1)).toBe('15 emails of this campaign are still pending.');
    expect(text).not.toContain('*Sender:*');
  });

  it('renders times with Slack date tokens so each viewer sees their own timezone', () => {
    const text = sectionText(
      buildRateLimitMessage(deferred(), { pending: 1, windowSeconds: HOUR }),
    );
    expect(text).toMatch(/<!date\^\d+\^\{time\}\|\d\d:\d\d UTC>/);
  });

  it('names the window honestly when it is not an hour (the 60 s demo window)', () => {
    const minute = buildRateLimitMessage(deferred({ limit: 5, resumeAt: 60_060_000 }), {
      pending: 3,
      windowSeconds: 60,
    });
    expect(sectionText(minute)).toContain('5 per rolling minute');
    expect(sectionText(minute)).toContain('<!date^60060^{time}|16:41 UTC>');

    const odd = buildRateLimitMessage(deferred(), { pending: 3, windowSeconds: 90 });
    expect(sectionText(odd)).toContain('200 per rolling 90 s window');
  });

  it('escapes Slack markup in the campaign subject and the sender address', () => {
    const text = sectionText(
      buildRateLimitMessage(
        data({ campaignSubject: 'Deal <!channel> & <https://evil.test|click>' }),
        {
          pending: 2,
          windowSeconds: HOUR,
        },
      ),
    );
    expect(text).not.toContain('<!channel>');
    expect(text).not.toContain('<https://evil.test');
    expect(text).toContain('Deal &lt;!channel&gt; &amp; &lt;https://evil.test|click&gt;');
  });
});

describe('other messages', () => {
  it('escapeMrkdwn only touches & < >', () => {
    expect(escapeMrkdwn('a & b < c > d "q" *bold*')).toBe('a &amp; b &lt; c &gt; d "q" *bold*');
  });

  it('the connected message names the channel, adding # when Slack omits it', () => {
    expect(buildConnectedMessage('#email-alerts').text).toBe(
      '✅ ReachInbox Scheduler connected to #email-alerts',
    );
    expect(buildConnectedMessage('email-alerts').text).toBe(
      '✅ ReachInbox Scheduler connected to #email-alerts',
    );
    expect(buildConnectedMessage('@shivam').text).toBe(
      '✅ ReachInbox Scheduler connected to @shivam',
    );
  });

  it('the test message says alerts are working', () => {
    expect(buildTestMessage().text).toMatch(/Slack alerts are working/);
  });
});

describe('classifyWebhookResponse (spec 11.2)', () => {
  it.each([
    [200, 'ok'],
    [204, ''],
  ])('%i is delivered', (status, body) => {
    expect(classifyWebhookResponse(status, body)).toEqual({ kind: 'delivered' });
  });

  it.each([
    [404, 'no_service'],
    [404, 'channel_not_found'],
    [403, 'action_prohibited'],
    [403, ''],
    [410, 'channel_is_archived'],
    [404, 'no_service\n'],
  ])('%i %s means the webhook is dead: revoke, do not retry', (status, body) => {
    expect(classifyWebhookResponse(status, body).kind).toBe('revoked');
  });

  it.each([
    [500, 'rollup_error'],
    [502, ''],
    [429, 'rate_limited'],
    [400, 'invalid_payload'],
    [404, 'something else entirely'],
  ])('%i %s is worth retrying', (status, body) => {
    expect(classifyWebhookResponse(status, body).kind).toBe('retry');
  });
});

describe('isAllowedWebhookUrl', () => {
  it('in production only https://hooks.slack.com is accepted', () => {
    expect(isAllowedWebhookUrl('https://hooks.slack.com/services/T/B/x', 'production')).toBe(true);
    for (const bad of [
      'http://hooks.slack.com/services/T/B/x',
      'https://hooks.slack.com.evil.test/services/T/B/x',
      'https://evil.test/hooks.slack.com',
      'http://127.0.0.1:9999/x',
      'not a url',
    ]) {
      expect(isAllowedWebhookUrl(bad, 'production'), bad).toBe(false);
    }
  });

  it('outside production any http(s) URL is accepted so tests can use a local server', () => {
    expect(isAllowedWebhookUrl('http://127.0.0.1:9999/x', 'test')).toBe(true);
    expect(isAllowedWebhookUrl('ftp://example.test/x', 'test')).toBe(false);
  });
});

describe('slackConfigFrom', () => {
  const base = {
    SESSION_SECRET: 'a'.repeat(32),
    ENCRYPTION_KEY: Buffer.alloc(32, 1).toString('base64'),
    DATABASE_URL: 'postgres://u:p@localhost:5432/db',
    REDIS_URL: 'redis://localhost:6379',
    ELASTICSEARCH_URL: 'http://localhost:9200',
    GOOGLE_CLIENT_ID: 'id',
    GOOGLE_CLIENT_SECRET: 'secret',
  };

  it('is null (feature shows "not configured") until all three Slack values are set', () => {
    expect(slackConfigFrom(parseEnv(base))).toBeNull();
    expect(
      slackConfigFrom(parseEnv({ ...base, SLACK_CLIENT_ID: 'x', SLACK_CLIENT_SECRET: 'y' })),
    ).toBeNull();
  });

  it('treats the unfilled .env.example redirect placeholder as not configured', () => {
    const env = parseEnv({
      ...base,
      SLACK_CLIENT_ID: 'x',
      SLACK_CLIENT_SECRET: 'y',
      SLACK_REDIRECT_URI: 'https://<your-ngrok-dev-domain>/api/integrations/slack/callback',
    });
    expect(slackConfigFrom(env)).toBeNull();
  });

  it('returns the config once everything is present', () => {
    const env = parseEnv({
      ...base,
      SLACK_CLIENT_ID: 'x',
      SLACK_CLIENT_SECRET: 'y',
      SLACK_REDIRECT_URI: 'https://abc.ngrok-free.dev/api/integrations/slack/callback',
    });
    expect(slackConfigFrom(env)).toEqual({
      clientId: 'x',
      clientSecret: 'y',
      redirectUri: 'https://abc.ngrok-free.dev/api/integrations/slack/callback',
      scopes: 'incoming-webhook',
    });
  });
});

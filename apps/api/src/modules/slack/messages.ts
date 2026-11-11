import type { RateLimitAlertData } from '../../queues/notificationQueue.js';
import type { SlackMessage } from './webhook.js';

/** Slack's mrkdwn treats & < > as markup, so user text (like a subject) must be escaped. */
export const escapeMrkdwn = (text: string): string =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

const hhmmUtc = (epochSeconds: number): string =>
  `${new Date(epochSeconds * 1000).toISOString().slice(11, 16)} UTC`;

/** Renders in each viewer's own timezone. The text after | is what old clients show. */
const dateToken = (epochSeconds: number): string =>
  `<!date^${epochSeconds}^{time}|${hhmmUtc(epochSeconds)}>`;

function windowLabel(windowSeconds: number): string {
  if (windowSeconds === 3600) return 'hour';
  if (windowSeconds === 60) return 'minute';
  return `${windowSeconds} s window`;
}

export interface RateLimitContext {
  /** Emails of the campaign that are still waiting to go out. */
  pending: number;
  windowSeconds: number;
}

/** The alert from spec 11.2. */
export function buildRateLimitMessage(
  data: RateLimitAlertData,
  { pending, windowSeconds }: RateLimitContext,
): SlackMessage {
  const start = data.window * windowSeconds;
  const end = start + windowSeconds;
  const limit = `${data.limit} / ${windowLabel(windowSeconds)} (${data.limitKind} limit)`;
  const subject = `"${escapeMrkdwn(data.campaignSubject)}"`;

  const lines =
    data.limitKind === 'sender'
      ? [
          `*Sender:* ${escapeMrkdwn(data.senderEmail)} · *Limit:* ${limit}`,
          `*Window:* ${dateToken(start)} to ${dateToken(end)}`,
          `Remaining emails were deferred, not dropped. Next sends start at ${dateToken(end)}.`,
          `*Campaign:* ${subject} · ${pending} emails pending`,
        ]
      : [
          `*Campaign:* ${subject} · *Limit:* ${limit}`,
          `*Window:* ${dateToken(start)} to ${dateToken(end)}`,
          `Remaining emails were deferred, not dropped. Next sends start at ${dateToken(end)}.`,
          `${pending} emails of this campaign are still pending.`,
        ];

  return {
    text:
      `Hourly sending limit reached (${data.limit} per ${windowLabel(windowSeconds)}, ` +
      `${data.limitKind} limit). Remaining emails were deferred, not dropped.`,
    blocks: [
      { type: 'header', text: { type: 'plain_text', text: '⚠️ Hourly sending limit reached' } },
      { type: 'section', text: { type: 'mrkdwn', text: lines.join('\n') } },
    ],
  };
}

/** Posted right after a successful connect: live proof in the channel. */
export function buildConnectedMessage(channel: string): SlackMessage {
  const name = channel.startsWith('#') || channel.startsWith('@') ? channel : `#${channel}`;
  return { text: `✅ ReachInbox Scheduler connected to ${name}` };
}

export function buildTestMessage(): SlackMessage {
  return { text: '✅ Test message from ReachInbox Scheduler. Slack alerts are working.' };
}

import type {
  OpsAlertData,
  RateLimitAlertData,
  UncertainAlertData,
} from '../../queues/notificationQueue.js';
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

/**
 * The alert from spec 11.2. The limit is a rolling window: at no moment do the last
 * `windowSeconds` hold more than `limit` sends.
 */
export function buildRateLimitMessage(
  data: RateLimitAlertData,
  { pending, windowSeconds }: RateLimitContext,
): SlackMessage {
  const limit = `${data.limit} per rolling ${windowLabel(windowSeconds)} (${data.limitKind} limit)`;
  const subject = `"${escapeMrkdwn(data.campaignSubject)}"`;
  const resume =
    data.resumeAt === undefined
      ? 'Further emails wait until the rolling window frees a seat.'
      : `Remaining emails were deferred, not dropped. Next send at ${dateToken(
          Math.ceil(data.resumeAt / 1000),
        )}.`;

  const lines =
    data.limitKind === 'sender'
      ? [
          `*Sender:* ${escapeMrkdwn(data.senderEmail)} · *Limit:* ${limit}`,
          resume,
          `*Campaign:* ${subject} · ${pending} emails pending`,
        ]
      : [
          `*Campaign:* ${subject} · *Limit:* ${limit}`,
          resume,
          `${pending} emails of this campaign are still pending.`,
        ];

  return {
    text:
      `Hourly sending limit reached (${data.limit} per rolling ${windowLabel(windowSeconds)}, ` +
      `${data.limitKind} limit). Remaining emails were deferred, not dropped.`,
    blocks: [
      { type: 'header', text: { type: 'plain_text', text: '⚠️ Hourly sending limit reached' } },
      { type: 'section', text: { type: 'mrkdwn', text: lines.join('\n') } },
    ],
  };
}

/** One email could not be confirmed as sent or not sent, so it is held for a decision. */
export function buildUncertainMessage(data: UncertainAlertData): SlackMessage {
  const lines = [
    `*To:* ${escapeMrkdwn(data.recipient)} · *From:* ${escapeMrkdwn(data.senderEmail)}`,
    `*Campaign:* "${escapeMrkdwn(data.campaignSubject)}"`,
    `*Why:* ${escapeMrkdwn(data.reason)}`,
    "It was not sent again automatically, to avoid a duplicate. Check the recipient's inbox or " +
      'the SMTP logs, then resolve it with `npm run emails:resolve -- --id ' +
      `${data.emailId} --as sent|failed|resend\`.`,
  ];
  return {
    text: `Delivery uncertain for ${data.recipient}: held for a decision, not resent.`,
    blocks: [
      { type: 'header', text: { type: 'plain_text', text: '❓ Delivery outcome unknown' } },
      { type: 'section', text: { type: 'mrkdwn', text: lines.join('\n') } },
    ],
  };
}

/** A problem the maintenance sweep found, for admins. */
export function buildOpsMessage(data: OpsAlertData): SlackMessage {
  return {
    text: `ReachInbox ops: ${data.title}`,
    blocks: [
      { type: 'header', text: { type: 'plain_text', text: `🚨 ${data.title}` } },
      {
        type: 'section',
        text: { type: 'mrkdwn', text: data.lines.map((line) => escapeMrkdwn(line)).join('\n') },
      },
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

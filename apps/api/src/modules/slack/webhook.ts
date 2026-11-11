import { env } from '../../config/env.js';

/** A Slack message: Block Kit blocks plus a plain-text fallback for notifications. */
export interface SlackMessage {
  text: string;
  blocks?: unknown[];
}

/** Slack answers these when the webhook can never work again (spec 11.2: 404 no_service, channel_not_found, 403). */
const DEAD_WEBHOOK_BODIES = new Set(['no_service', 'channel_not_found', 'channel_is_archived']);

export type WebhookOutcome =
  | { kind: 'delivered' }
  /** The webhook is gone for good: mark the connection revoked and do not retry. */
  | { kind: 'revoked'; reason: string }
  /** Anything else (5xx, rate limiting, odd replies): worth trying again with backoff. */
  | { kind: 'retry'; reason: string };

export function classifyWebhookResponse(status: number, body: string): WebhookOutcome {
  const text = body.trim();
  if (status >= 200 && status < 300) return { kind: 'delivered' };
  if (status === 403 || DEAD_WEBHOOK_BODIES.has(text)) {
    return { kind: 'revoked', reason: `webhook rejected (${status} ${text || 'no body'})` };
  }
  return { kind: 'retry', reason: `webhook answered ${status} ${text.slice(0, 80)}`.trim() };
}

/** A network problem or timeout talking to Slack. Always retryable. */
export class SlackDeliveryError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'SlackDeliveryError';
  }
}

/** The webhook URL comes from Slack's own OAuth reply. In production it must be Slack's host. */
export function isAllowedWebhookUrl(url: string, nodeEnv: string = env.NODE_ENV): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (nodeEnv === 'production') {
    return parsed.protocol === 'https:' && parsed.hostname === 'hooks.slack.com';
  }
  return parsed.protocol === 'https:' || parsed.protocol === 'http:';
}

/** Spec: a plain fetch POST to the incoming-webhook URL. Ten seconds is plenty for Slack. */
const WEBHOOK_TIMEOUT_MS = 10_000;

export async function postToWebhook(
  url: string,
  message: SlackMessage,
  fetchImpl: typeof fetch = fetch,
): Promise<WebhookOutcome> {
  let response: Response;
  try {
    response = await fetchImpl(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(message),
      signal: AbortSignal.timeout(WEBHOOK_TIMEOUT_MS),
    });
  } catch (err) {
    // The URL is a secret, so it is never part of the message.
    throw new SlackDeliveryError(`could not reach Slack: ${(err as Error).name}`, { cause: err });
  }
  return classifyWebhookResponse(response.status, await response.text());
}

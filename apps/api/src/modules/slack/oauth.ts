import { WebClient } from '@slack/web-api';
import type { Redis } from 'ioredis';
import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import type { SlackConfig } from '../../config/env.schema.js';
import type { SlackConnection } from '../../db/schema.js';
import { redisKey } from '../../lib/redisKeys.js';
import { logger } from '../../lib/logger.js';
import { describeError } from '../../lib/errors.js';
import { deliverToUser } from './notifier.js';
import { buildConnectedMessage } from './messages.js';
import { upsertConnection } from './repo.js';

/** The two calls to Slack's API. Everything else in this module is our own code around them. */
export interface SlackApi {
  /** oauth.v2.access: trades the code for the token and the incoming webhook. */
  exchangeCode(code: string, config: SlackConfig): Promise<unknown>;
  /** auth.revoke: best effort when the user disconnects. */
  revokeToken(token: string): Promise<void>;
}

export const realSlackApi: SlackApi = {
  exchangeCode: (code, config) =>
    new WebClient().oauth.v2.access({
      client_id: config.clientId,
      client_secret: config.clientSecret,
      code,
      redirect_uri: config.redirectUri,
    }),
  async revokeToken(token) {
    await new WebClient(token).auth.revoke();
  },
};

/** Spec 11.1: the state lives in Redis for 10 minutes. */
const STATE_TTL_S = 10 * 60;
const STATE_PATTERN = /^[A-Za-z0-9_-]{20,128}$/;

/** 32 random bytes, remembered against the user who clicked Connect. */
export async function createInstallState(redis: Redis, userId: string): Promise<string> {
  const state = randomBytes(32).toString('base64url');
  await redis.set(redisKey('slack', 'state', state), userId, 'EX', STATE_TTL_S);
  return state;
}

/**
 * The callback arrives from Slack with no session cookie, so the state is the only thing that
 * says who this is. GETDEL makes it single use: a replayed or forged state finds nothing.
 */
export async function consumeInstallState(redis: Redis, state: string): Promise<string | null> {
  if (!STATE_PATTERN.test(state)) return null;
  return redis.getdel(redisKey('slack', 'state', state));
}

export function authorizeUrl(config: SlackConfig, state: string): string {
  const url = new URL('https://slack.com/oauth/v2/authorize');
  url.searchParams.set('client_id', config.clientId);
  url.searchParams.set('scope', config.scopes);
  url.searchParams.set('redirect_uri', config.redirectUri);
  url.searchParams.set('state', state);
  return url.toString();
}

/** The parts of Slack's oauth.v2.access reply that we rely on. Anything else is ignored. */
const oauthResponseSchema = z.object({
  ok: z.literal(true),
  access_token: z.string().min(1),
  scope: z.string().optional(),
  team: z.object({ id: z.string(), name: z.string().nullish() }),
  incoming_webhook: z.object({
    url: z.url(),
    channel: z.string().min(1),
    channel_id: z.string().min(1),
  }),
});

export interface CompleteInstallDeps {
  fetchImpl?: typeof fetch;
}

/**
 * Stores what Slack handed back (encrypted) and posts "connected" to the channel, which is
 * live proof that the webhook works. A failed welcome message does not undo the connection.
 */
export async function completeInstall(
  userId: string,
  oauthResponse: unknown,
  deps: CompleteInstallDeps = {},
): Promise<SlackConnection> {
  const parsed = oauthResponseSchema.parse(oauthResponse);
  const connection = await upsertConnection({
    userId,
    teamId: parsed.team.id,
    teamName: parsed.team.name ?? parsed.team.id,
    channel: parsed.incoming_webhook.channel,
    channelId: parsed.incoming_webhook.channel_id,
    webhookUrl: parsed.incoming_webhook.url,
    accessToken: parsed.access_token,
    scope: parsed.scope ?? '',
  });

  try {
    const result = await deliverToUser(userId, buildConnectedMessage(connection.channel), {
      fetchImpl: deps.fetchImpl,
    });
    if (result.status !== 'delivered') {
      logger.warn(
        { userId, result: result.status },
        'slack connected but the welcome message was not delivered',
      );
    }
  } catch (err) {
    logger.warn(
      { userId, err: describeError(err) },
      'slack connected but the welcome message failed',
    );
  }
  return connection;
}

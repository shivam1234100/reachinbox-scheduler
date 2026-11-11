import type { SlackFlash } from '@reachinbox/shared';
import { Router } from 'express';
import type { Redis } from 'ioredis';
import { z } from 'zod';
import { env } from '../../config/env.js';
import { slackConfigFrom } from '../../config/env.schema.js';
import { decrypt } from '../../lib/crypto.js';
import { AppError, describeError } from '../../lib/errors.js';
import { logger } from '../../lib/logger.js';
import { currentUser } from '../auth/requireAuth.js';
import { buildTestMessage } from './messages.js';
import { deliverToUser } from './notifier.js';
import {
  authorizeUrl,
  completeInstall,
  consumeInstallState,
  createInstallState,
  realSlackApi,
  type SlackApi,
} from './oauth.js';
import { deleteConnection, findConnection, toStatus } from './repo.js';
import { SlackDeliveryError } from './webhook.js';

export interface SlackRouterDeps {
  redis: Redis;
  /** The calls to Slack's API. Defaults to the real thing. */
  api?: SlackApi;
  /** Fetch for webhook posts. Defaults to the real one. */
  fetchImpl?: typeof fetch;
}

const slackConfig = () => slackConfigFrom(env);

/** Where Slack sends the browser after connecting (or failing to). The SPA turns it into a toast. */
function appUrl(path: string, flash: SlackFlash): string {
  return new URL(`${path}?slack=${flash}`, env.FRONTEND_URL).toString();
}

const callbackQuerySchema = z.object({
  code: z.string().min(1).optional(),
  state: z.string().min(1).optional(),
  error: z.string().min(1).optional(),
});

/**
 * Two routers, because the OAuth callback is reached through ngrok with no session cookie
 * (the state identifies the user), while everything else needs a signed-in user.
 */
export function createSlackRouters({ redis, api = realSlackApi, fetchImpl }: SlackRouterDeps) {
  const publicRouter = Router();
  const privateRouter = Router();

  // Slack sends the browser here with ?code&state (or ?error).
  publicRouter.get('/callback', async (req, res) => {
    const query = callbackQuerySchema.safeParse(req.query);
    if (!query.success || !query.data.state) return res.redirect(appUrl('/', 'error'));
    const { code, state, error } = query.data;

    // Consumed even when Slack reports a problem, so a state can never be used twice.
    const userId = await consumeInstallState(redis, state);
    if (!userId) return res.redirect(appUrl('/', 'error')); // missing, expired or already used
    if (error === 'access_denied') return res.redirect(appUrl('/', 'denied'));

    const config = slackConfig();
    if (error || !code || !config) return res.redirect(appUrl('/', 'error'));

    try {
      const oauthResponse = await api.exchangeCode(code, config);
      await completeInstall(userId, oauthResponse, { fetchImpl });
      return res.redirect(appUrl('/scheduled', 'connected'));
    } catch (err) {
      // Never log the code, the tokens or the webhook URL.
      logger.warn({ err: describeError(err) }, 'slack connect failed');
      return res.redirect(appUrl('/', 'error'));
    }
  });

  privateRouter.get('/', async (req, res) => {
    const connection = await findConnection(currentUser(req).id);
    res.set('Cache-Control', 'no-store');
    res.json(toStatus(connection, slackConfig() !== null));
  });

  // A browser navigation (through the Vite proxy, so the session cookie is sent).
  privateRouter.get('/install', async (req, res) => {
    const config = slackConfig();
    if (!config) return res.redirect(appUrl('/scheduled', 'error'));
    const state = await createInstallState(redis, currentUser(req).id);
    return res.redirect(authorizeUrl(config, state));
  });

  privateRouter.post('/test', async (req, res) => {
    let result;
    try {
      result = await deliverToUser(currentUser(req).id, buildTestMessage(), { fetchImpl });
    } catch (err) {
      if (err instanceof SlackDeliveryError) {
        throw new AppError(
          502,
          'SLACK_UNAVAILABLE',
          'Could not reach Slack. Try again in a moment.',
        );
      }
      throw err;
    }
    if (result.status === 'skipped') {
      throw new AppError(409, 'SLACK_NOT_CONNECTED', 'Slack is not connected');
    }
    if (result.status === 'revoked') {
      throw new AppError(
        409,
        'SLACK_CONNECTION_REVOKED',
        'Slack no longer accepts this connection. Reconnect Slack to continue.',
      );
    }
    res.json({ ok: true });
  });

  privateRouter.delete('/', async (req, res) => {
    const userId = currentUser(req).id;
    const connection = await findConnection(userId);
    if (connection) {
      try {
        await api.revokeToken(decrypt(connection.accessTokenEnc));
      } catch (err) {
        // Best effort: the row is deleted either way, so alerts stop immediately.
        logger.warn({ userId, err: describeError(err) }, 'slack token revoke failed, continuing');
      }
      await deleteConnection(userId);
    }
    res.status(204).end();
  });

  return { publicRouter, privateRouter };
}

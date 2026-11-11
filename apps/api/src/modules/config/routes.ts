import type { ConfigResponse } from '@reachinbox/shared';
import { Router } from 'express';
import { env } from '../../config/env.js';

export const configRouter = Router();

/** The limits the compose form must respect, straight from the server's env config. */
configRouter.get('/', (_req, res) => {
  const body: ConfigResponse = {
    maxEmailsPerHour: env.MAX_EMAILS_PER_HOUR_PER_SENDER,
    minDelayBetweenSendsMs: env.MIN_DELAY_BETWEEN_SENDS_MS,
    maxRecipients: env.MAX_RECIPIENTS_PER_CAMPAIGN,
    bullBoardPath: env.BULL_BOARD_PATH,
  };
  res.json(body);
});

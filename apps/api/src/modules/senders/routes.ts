import type { SenderSummary } from '@reachinbox/shared';
import { Router } from 'express';
import { listActiveSenders, toSenderSummary } from './repo.js';

export const sendersRouter = Router();

/** Active senders for the compose form: id, label and email only. No credentials. */
sendersRouter.get('/', async (_req, res) => {
  const items: SenderSummary[] = (await listActiveSenders()).map(toSenderSummary);
  res.json(items);
});

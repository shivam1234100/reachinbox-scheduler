import { createBullBoard } from '@bull-board/api';
import { BullMQAdapter } from '@bull-board/api/bullMQAdapter';
import { ExpressAdapter } from '@bull-board/express';
import type { Router } from 'express';
import { env } from '../config/env.js';
import { getEmailQueue } from '../queues/emailQueue.js';
import { getNotificationQueue } from '../queues/notificationQueue.js';

/**
 * The live queue dashboard (spec section 14). Phase 5 adds the search-index queue to this list.
 */
export function createBoardRouter(): Router {
  const serverAdapter = new ExpressAdapter();
  serverAdapter.setBasePath(env.BULL_BOARD_PATH);
  createBullBoard({
    queues: [new BullMQAdapter(getEmailQueue()), new BullMQAdapter(getNotificationQueue())],
    serverAdapter,
    options: { uiConfig: { boardTitle: 'ReachInbox Queues' } },
  });
  return serverAdapter.getRouter() as Router;
}

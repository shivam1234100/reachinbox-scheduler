import { createBullBoard } from '@bull-board/api';
import { BullMQAdapter } from '@bull-board/api/bullMQAdapter';
import { ExpressAdapter } from '@bull-board/express';
import type { Router } from 'express';
import { env } from '../config/env.js';
import { getEmailQueue } from '../queues/emailQueue.js';
import { getMaintenanceQueue } from '../queues/maintenanceQueue.js';
import { getNotificationQueue } from '../queues/notificationQueue.js';
import { getSearchQueue } from '../queues/searchQueue.js';

/**
 * The live queue dashboard (spec section 14): email-send, notifications, search-index and the
 * maintenance sweep. Admins only (see app.ts): it can retry, promote and delete jobs.
 */
export function createBoardRouter(): Router {
  const serverAdapter = new ExpressAdapter();
  serverAdapter.setBasePath(env.BULL_BOARD_PATH);
  createBullBoard({
    queues: [getEmailQueue(), getNotificationQueue(), getSearchQueue(), getMaintenanceQueue()].map(
      (queue) => new BullMQAdapter(queue),
    ),
    serverAdapter,
    options: { uiConfig: { boardTitle: 'ReachInbox Queues' } },
  });
  return serverAdapter.getRouter() as Router;
}

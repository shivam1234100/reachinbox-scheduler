import { Queue } from 'bullmq';
import type { Redis } from 'ioredis';
import { env } from '../config/env.js';
import { closeRedis, createBullConnection } from './connection.js';

export const SEARCH_QUEUE = 'search-index';
export const SEARCH_UPSERT_JOB = 'upsert';

/** The ids only. The worker reads the current rows from Postgres when the job runs. */
export interface SearchIndexJobData {
  emailIds: string[];
}

/** Spec section 7: index jobs are created in chunks. */
const ENQUEUE_CHUNK = 500;
const ONE_DAY_S = 24 * 60 * 60;

let queue: Queue<SearchIndexJobData> | undefined;
let connection: Redis | undefined;

/** Created on first use, so importing this module opens no Redis connection. */
export function getSearchQueue(): Queue<SearchIndexJobData> {
  if (!queue) {
    connection = createBullConnection('reachinbox-queue-search');
    queue = new Queue<SearchIndexJobData>(SEARCH_QUEUE, {
      connection,
      prefix: env.QUEUE_PREFIX,
      defaultJobOptions: {
        attempts: env.SEARCH_JOB_ATTEMPTS,
        // The delay comes from the search worker's backoff strategy (exponential, with a cap).
        backoff: { type: 'custom' },
        removeOnComplete: { age: ONE_DAY_S, count: 5_000 },
        removeOnFail: { age: 7 * ONE_DAY_S },
      },
    });
    queue.on('error', () => {
      // Connection errors are already logged once per outage by the connection itself.
    });
  }
  return queue;
}

/**
 * Queues an upsert for these emails. Job ids are NOT deterministic on purpose: a job that already
 * ran (or is running) must not swallow a newer change. Because every job re-reads Postgres, extra
 * jobs only cost a little work.
 */
export async function enqueueSearchIndex(emailIds: readonly string[]): Promise<void> {
  const searchQueue = getSearchQueue();
  for (let i = 0; i < emailIds.length; i += ENQUEUE_CHUNK) {
    await searchQueue.add(SEARCH_UPSERT_JOB, { emailIds: emailIds.slice(i, i + ENQUEUE_CHUNK) });
  }
}

export async function closeSearchQueue(): Promise<void> {
  const closing = queue;
  const closingConnection = connection;
  queue = undefined;
  connection = undefined;
  await closing?.close();
  if (closingConnection) await closeRedis(closingConnection);
}

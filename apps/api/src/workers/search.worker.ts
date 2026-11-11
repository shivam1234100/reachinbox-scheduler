import { UnrecoverableError, Worker, type Job } from 'bullmq';
import { z } from 'zod';
import { env } from '../config/env.js';
import { describeError } from '../lib/errors.js';
import { logger } from '../lib/logger.js';
import { indexEmails, type IndexResult } from '../modules/search/indexer.js';
import { closeRedis, createBullConnection } from '../queues/connection.js';
import { SEARCH_QUEUE, type SearchIndexJobData } from '../queues/searchQueue.js';

const jobDataSchema = z.object({ emailIds: z.array(z.uuid()).min(1) });

export interface SearchProcessorDeps {
  /** Replaceable so tests can make Elasticsearch fail on demand. */
  indexEmails?: (emailIds: string[]) => Promise<IndexResult>;
}

/** Spec section 13: load the current rows from Postgres and upsert them with `_id` = email id. */
export function createSearchProcessor(deps: SearchProcessorDeps = {}) {
  const run = deps.indexEmails ?? ((ids: string[]) => indexEmails(ids));
  return async function processSearchIndex(job: Pick<Job<SearchIndexJobData>, 'data'>) {
    const data = jobDataSchema.safeParse(job.data);
    // A malformed job can never succeed, so retrying it 50 times would only add noise.
    if (!data.success) throw new UnrecoverableError('search-index job has no valid emailIds');
    return run(data.data.emailIds);
  };
}

/**
 * Exponential backoff with a cap (2 s, 4 s, 8 s … up to SEARCH_JOB_BACKOFF_MAX_MS). Plain
 * exponential would reach hours after a dozen failures; the cap keeps the backlog catching up
 * within a minute of Elasticsearch coming back, however long it was away.
 */
export function searchBackoff(attemptsMade: number): number {
  const exponent = Math.min(Math.max(attemptsMade, 1) - 1, 30);
  return Math.min(env.SEARCH_JOB_BACKOFF_MS * 2 ** exponent, env.SEARCH_JOB_BACKOFF_MAX_MS);
}

export interface SearchWorkerHandle {
  worker: Worker<SearchIndexJobData>;
  close(): Promise<void>;
}

export function createSearchWorker(deps: SearchProcessorDeps = {}): SearchWorkerHandle {
  const connection = createBullConnection('reachinbox-worker-search');
  const worker = new Worker<SearchIndexJobData>(SEARCH_QUEUE, createSearchProcessor(deps), {
    connection,
    prefix: env.QUEUE_PREFIX,
    concurrency: env.SEARCH_WORKER_CONCURRENCY,
    settings: { backoffStrategy: (attemptsMade) => searchBackoff(attemptsMade) },
  });

  // During an outage every queued job fails over and over. Say so on the first failure and then
  // only now and then, so the log does not fill up while Elasticsearch is away.
  worker.on('failed', (job, err) => {
    const attempt = job?.attemptsMade ?? 0;
    if (attempt === 1 || attempt % 10 === 0 || attempt >= (job?.opts.attempts ?? Infinity)) {
      logger.warn(
        { jobId: job?.id, attempt, err: describeError(err) },
        'search-index job failed, will retry',
      );
    }
  });
  worker.on('error', (err) => logger.error({ err: describeError(err) }, 'search worker error'));

  return {
    worker,
    async close() {
      await worker.close();
      await closeRedis(connection);
    },
  };
}

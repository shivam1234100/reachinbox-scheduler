import { describeError } from '../../lib/errors.js';
import { logger } from '../../lib/logger.js';
import { enqueueSearchIndex } from '../../queues/searchQueue.js';

/**
 * Tells the search index that these emails changed. It NEVER throws: search is a convenience,
 * and a Redis hiccup here must not fail a send or a request. If a notice is lost, the index is
 * simply a little behind until the email changes again or `npm run es:reindex` runs.
 */
export async function notifySearchIndex(emailIds: readonly string[]): Promise<void> {
  if (emailIds.length === 0) return;
  try {
    await enqueueSearchIndex(emailIds);
  } catch (err) {
    logger.error(
      { emails: emailIds.length, err: describeError(err) },
      'could not queue a search-index update; run "npm run es:reindex" if search looks stale',
    );
  }
}

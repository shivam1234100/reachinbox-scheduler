import { errors, type Client } from '@elastic/elasticsearch';
import { env } from '../../config/env.js';
import { es } from '../../lib/elastic.js';
import { EMAILS_INDEX_BODY } from './mapping.js';

/**
 * Creates the `emails` index if it is missing. Safe to call from several processes at once: the
 * loser of the race gets "already exists", which is the outcome it wanted. Returns whether this
 * call created it.
 *
 * Writing to a missing index would make Elasticsearch invent one with a guessed mapping (the
 * recipient would be plain text, with no search-as-you-type), so every writer calls this first.
 */
export async function ensureEmailsIndex(client: Client = es): Promise<boolean> {
  const index = env.ES_EMAILS_INDEX;
  if (await client.indices.exists({ index })) return false;
  try {
    await client.indices.create({ index, ...EMAILS_INDEX_BODY });
    return true;
  } catch (err) {
    if (isAlreadyExists(err)) return false;
    throw err;
  }
}

/** Deletes the index (if there is one) and creates it again, empty, with the current mapping. */
export async function recreateEmailsIndex(client: Client = es): Promise<void> {
  await client.indices.delete({ index: env.ES_EMAILS_INDEX, ignore_unavailable: true });
  await client.indices.create({ index: env.ES_EMAILS_INDEX, ...EMAILS_INDEX_BODY });
}

function isAlreadyExists(err: unknown): boolean {
  return (
    err instanceof errors.ResponseError &&
    err.statusCode === 400 &&
    JSON.stringify(err.body ?? '').includes('resource_already_exists_exception')
  );
}

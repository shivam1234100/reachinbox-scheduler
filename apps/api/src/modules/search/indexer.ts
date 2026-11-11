import type { Client } from '@elastic/elasticsearch';
import { env } from '../../config/env.js';
import { es } from '../../lib/elastic.js';
import { logger } from '../../lib/logger.js';
import { loadDocuments, type EmailDocument } from './documents.js';
import { ensureEmailsIndex } from './indexAdmin.js';

export interface IndexResult {
  /** Documents written. */
  indexed: number;
  /** Ids with no row in Postgres any more, removed from the index. */
  removed: number;
  /** Writes ignored because the index already holds a newer copy of that email. */
  superseded: number;
  /** Documents Elasticsearch refused for good (for example a mapping error). `es:reindex` retries. */
  rejected: number;
}

/** A failure worth retrying: Elasticsearch is down, overloaded or timing out. */
export class SearchUnavailableError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'SearchUnavailableError';
  }
}

interface Drop {
  status: number;
  type: string | undefined;
}

/** 409 means someone wrote a newer version. 429 and 5xx are transient. Other 4xx will never work. */
const isConflict = (d: Drop) => d.status === 409;
const isTransient = (d: Drop) => d.status === 429 || d.status >= 500;

/**
 * Brings the index in line with Postgres for these emails (spec section 13).
 *
 * The content always comes from Postgres at the moment the job runs, so jobs can run in any order
 * and as many times as they like. The row's `updated_at` is the document's external version, so
 * if two jobs overlap, the one that read older data loses instead of overwriting newer data.
 *
 * Throws (so BullMQ retries) when Elasticsearch is unreachable or answers with a transient error.
 */
export async function indexEmails(
  emailIds: readonly string[],
  options: { client?: Client; refresh?: boolean } = {},
): Promise<IndexResult> {
  const client = options.client ?? es;
  const index = env.ES_EMAILS_INDEX;
  const refresh = options.refresh ?? false;
  const result: IndexResult = { indexed: 0, removed: 0, superseded: 0, rejected: 0 };
  if (emailIds.length === 0) return result;

  const documents = await loadDocuments(emailIds);
  const present = new Set(documents.map((d) => d.id));
  const gone = [...new Set(emailIds)].filter((id) => !present.has(id));

  try {
    await ensureEmailsIndex(client);

    const collectInto =
      (into: Drop[]) => (drop: { status: number; error: { type?: string } | null }) =>
        into.push({ status: drop.status, type: drop.error?.type });
    const writeDrops: Drop[] = [];
    const deleteDrops: Drop[] = [];

    if (documents.length > 0) {
      await client.helpers.bulk<EmailDocument>({
        datasource: documents,
        refresh,
        retries: 0,
        onDocument: (doc) => ({
          index: {
            _index: index,
            _id: doc.id,
            version: Date.parse(doc.updatedAt),
            version_type: 'external_gte',
          },
        }),
        onDrop: collectInto(writeDrops),
      });
    }
    if (gone.length > 0) {
      await client.helpers.bulk<string>({
        datasource: gone,
        refresh,
        retries: 0,
        onDocument: (id) => ({ delete: { _index: index, _id: id } }),
        onDrop: collectInto(deleteDrops),
      });
    }

    const drops = [...writeDrops, ...deleteDrops];
    const refused = drops.filter((d) => !isConflict(d) && !isTransient(d));
    result.superseded = writeDrops.filter(isConflict).length;
    result.rejected = refused.length;
    result.indexed = documents.length - writeDrops.length;
    result.removed = gone.length - deleteDrops.length;

    if (refused.length > 0) {
      logger.error(
        { refused },
        'elasticsearch refused some documents for good; run "npm run es:reindex" after fixing the cause',
      );
    }
    const transient = drops.filter(isTransient);
    if (transient.length > 0) {
      throw new SearchUnavailableError(
        `Elasticsearch answered ${transient[0]!.status} for ${transient.length} document(s)`,
      );
    }
    return result;
  } catch (err) {
    if (err instanceof SearchUnavailableError) throw err;
    throw new SearchUnavailableError(
      `Elasticsearch is not accepting writes: ${(err as Error).message}`,
      { cause: err },
    );
  }
}

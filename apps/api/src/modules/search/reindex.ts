import type { Client } from '@elastic/elasticsearch';
import { env } from '../../config/env.js';
import { es } from '../../lib/elastic.js';
import { iterateDocuments, type EmailDocument } from './documents.js';
import { recreateEmailsIndex } from './indexAdmin.js';

/** Documents per bulk request when rebuilding. */
const REINDEX_BATCH = 1000;

export interface ReindexResult {
  /** Rows read from Postgres. */
  read: number;
  /** Documents Elasticsearch accepted. */
  indexed: number;
  /** Documents Elasticsearch refused (each one is listed in `failures`). */
  failed: number;
  failures: Array<{ id: string; status: number; reason: string | undefined }>;
}

/**
 * `npm run es:reindex` (spec section 13): delete the index, create it again with the current
 * mapping, and bulk-load every email from Postgres in batches. Postgres is never changed.
 *
 * Search is empty until the load finishes, and a failed document is reported, not skipped quietly.
 * Changes made while it runs are not lost: the search-index queue keeps writing to the new index.
 */
export async function reindexAll(client: Client = es): Promise<ReindexResult> {
  await recreateEmailsIndex(client);

  const result: ReindexResult = { read: 0, indexed: 0, failed: 0, failures: [] };
  for await (const batch of iterateDocuments(REINDEX_BATCH)) {
    result.read += batch.length;
    const stats = await client.helpers.bulk<EmailDocument>({
      datasource: batch,
      onDocument: (doc) => ({
        index: {
          _index: env.ES_EMAILS_INDEX,
          _id: doc.id,
          version: Date.parse(doc.updatedAt),
          version_type: 'external_gte',
        },
      }),
      onDrop: (drop) => {
        // 409 means the queue already wrote a newer copy of this email while we were loading.
        if (drop.status === 409) return;
        result.failures.push({
          id: (drop.document as EmailDocument).id,
          status: drop.status,
          reason: drop.error?.reason ?? undefined,
        });
      },
    });
    result.indexed += stats.successful;
  }
  result.failed = result.failures.length;

  await client.indices.refresh({ index: env.ES_EMAILS_INDEX });
  return result;
}

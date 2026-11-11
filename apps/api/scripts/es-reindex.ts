import { env } from '../src/config/env.js';
import { pool } from '../src/db/client.js';
import { es } from '../src/lib/elastic.js';
import { describeError } from '../src/lib/errors.js';
import { reindexAll } from '../src/modules/search/reindex.js';

/**
 * `npm run es:reindex`
 * Rebuilds the search index from Postgres: deletes it, creates it again and loads every email.
 */
const started = Date.now();
try {
  console.log(`Rebuilding index "${env.ES_EMAILS_INDEX}" from Postgres…`);
  const result = await reindexAll();
  console.log(
    `Read ${result.read} email(s), indexed ${result.indexed}, failed ${result.failed} (${((Date.now() - started) / 1000).toFixed(1)} s).`,
  );
  for (const f of result.failures.slice(0, 20))
    console.log(`  ${f.id}: ${f.status} ${f.reason ?? ''}`);
  if (result.failed > 0) process.exitCode = 1;
} catch (err) {
  console.error(`Reindex failed: ${describeError(err)}`);
  console.error('Is Elasticsearch running? Try: npm run infra:up');
  process.exitCode = 1;
} finally {
  await pool.end();
  await es.close();
}

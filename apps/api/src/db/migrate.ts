import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { fileURLToPath } from 'node:url';
import { describeError } from '../lib/errors.js';
import { logger } from '../lib/logger.js';
import { db, pool } from './client.js';

/** `npm run db:migrate`: applies pending migrations from src/db/migrations, then exits. */
try {
  await migrate(db, { migrationsFolder: fileURLToPath(new URL('./migrations', import.meta.url)) });
  logger.info('migrations applied');
} catch (err) {
  logger.fatal({ err: describeError(err) }, 'migration failed');
  process.exitCode = 1;
} finally {
  await pool.end();
}

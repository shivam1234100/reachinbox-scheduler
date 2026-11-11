import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { fileURLToPath } from 'node:url';
import { Pool } from 'pg';
import { TEST_DATABASE_URL, assertTestDatabase } from './testDb.js';

/** Applies pending migrations to the test database once, before any test file runs. */
export default async function setup(): Promise<void> {
  assertTestDatabase(TEST_DATABASE_URL);
  const pool = new Pool({ connectionString: TEST_DATABASE_URL });
  try {
    await migrate(drizzle(pool), {
      migrationsFolder: fileURLToPath(new URL('../src/db/migrations', import.meta.url)),
    });
  } finally {
    await pool.end();
  }
}

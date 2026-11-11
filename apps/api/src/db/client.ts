import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { env } from '../config/env.js';
import { logger } from '../lib/logger.js';
import * as schema from './schema.js';

// Postgres is the source of truth for email state. The pool opens no connection until the
// first query.
export const pool = new Pool({ connectionString: env.DATABASE_URL });

// Idle clients can error (for example when the database restarts). Log, don't crash.
pool.on('error', (err) => logger.error({ err: err.message }, 'postgres pool error'));

export const db = drizzle(pool, { schema });
export type Database = typeof db;

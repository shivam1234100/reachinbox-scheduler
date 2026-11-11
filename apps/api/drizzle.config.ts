import { defineConfig } from 'drizzle-kit';

// `drizzle-kit generate` only diffs the schema file, so it needs no database connection.
// Migrations are applied by src/db/migrate.ts (`npm run db:migrate`), not by drizzle-kit.
export default defineConfig({
  dialect: 'postgresql',
  schema: './src/db/schema.ts',
  out: './src/db/migrations',
});

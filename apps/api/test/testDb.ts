/**
 * Tests run against the separate `reachinbox_test` database from docker-compose, never the
 * development database. Override with TEST_DATABASE_URL in the shell if yours differs.
 */
export const TEST_DATABASE_URL =
  process.env.TEST_DATABASE_URL ??
  'postgres://reachinbox:reachinbox@localhost:5432/reachinbox_test';

/** Refuses to run migrations or tests against anything that is not clearly a test database. */
export function assertTestDatabase(url: string): void {
  const database = new URL(url).pathname.replace(/^\//, '');
  if (!database.endsWith('_test')) {
    throw new Error(`Refusing to run tests against database "${database}": name must end in _test`);
  }
}

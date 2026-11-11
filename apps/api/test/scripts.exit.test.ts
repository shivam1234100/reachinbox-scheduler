import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { es } from '../src/lib/elastic.js';
import {
  closeTestQueues,
  createTestSender,
  createTestUser,
  resetDatabase,
  resetQueue,
  resetSearchIndex,
} from './helpers.js';

const run = promisify(execFile);

/**
 * Runs a script the way `npm run` does, in its own process, with the test environment (test
 * database, test Redis prefixes, test index). The point of these tests is that every script EXITS:
 * one connection left open makes node wait forever, which is how `load:test` once hung after it
 * had finished its work. The timeout turns a hang into a failure.
 */
async function script(name: string, args: string[] = []) {
  const started = Date.now();
  const { stdout, stderr } = await run('npx', ['tsx', `scripts/${name}`, ...args], {
    cwd: process.cwd(),
    env: process.env,
    timeout: 45_000,
    killSignal: 'SIGKILL',
  });
  return { stdout, stderr, seconds: (Date.now() - started) / 1000 };
}

beforeEach(async () => {
  await resetDatabase();
  await resetQueue();
  await resetSearchIndex();
});

afterAll(async () => {
  await resetDatabase();
  await resetQueue();
  await resetSearchIndex();
  await closeTestQueues();
  await es.close();
});

describe('scripts exit when they are done', () => {
  it('load:test schedules a campaign and exits', async () => {
    await createTestSender();
    const { stdout, seconds } = await script('load-test.ts', [
      '--count',
      '25',
      '--sender',
      'rotate',
      '--start-in',
      '1h',
      '--user-email',
      'load@example.test',
      '--create',
    ]);
    expect(stdout).toMatch(/Scheduled 25 emails/);
    expect(seconds).toBeLessThan(30);
  });

  it('check:duplicates prints "0 duplicates" and exits', async () => {
    const { stdout } = await script('check-duplicates.ts');
    expect(stdout.trim()).toBe('0 duplicates');
  });

  it('es:reindex rebuilds the index from Postgres and exits', async () => {
    await createTestUser();
    const { stdout } = await script('es-reindex.ts');
    expect(stdout).toMatch(/Read 0 email\(s\), indexed 0, failed 0/);
  });

  it('dev:session prints a cookie for an existing user and exits', async () => {
    const user = await createTestUser();
    const { stdout } = await script('dev-session.ts', ['--email', user.email]);
    expect(stdout.trim()).toMatch(/^ri_session=ey/);
  });
});

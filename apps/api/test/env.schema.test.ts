import { describe, expect, it } from 'vitest';
import { EnvError, parseEnv } from '../src/config/env.schema.js';

const valid = {
  SESSION_SECRET: 'a'.repeat(32),
  ENCRYPTION_KEY: Buffer.alloc(32, 1).toString('base64'),
  DATABASE_URL: 'postgres://user:pass@localhost:5432/db',
  REDIS_URL: 'redis://localhost:6379',
  ELASTICSEARCH_URL: 'http://localhost:9200',
  GOOGLE_CLIENT_ID: 'client-id.apps.googleusercontent.com',
  GOOGLE_CLIENT_SECRET: 'client-secret',
};

function problemsFor(source: Record<string, string | undefined>): string[] {
  try {
    parseEnv(source);
  } catch (err) {
    if (err instanceof EnvError) return err.problems;
    throw err;
  }
  throw new Error('expected parseEnv to throw');
}

describe('parseEnv', () => {
  it('applies the documented defaults', () => {
    const env = parseEnv(valid);
    expect(env).toMatchObject({
      NODE_ENV: 'development',
      API_PORT: 4000,
      FRONTEND_URL: 'http://localhost:5173',
      WORKER_CONCURRENCY: 5,
      MIN_DELAY_BETWEEN_SENDS_MS: 2000,
      MAX_EMAILS_PER_HOUR_PER_SENDER: 200,
      RATE_LIMIT_WINDOW_SECONDS: 3600,
      RATE_LIMIT_MAX_LOOKAHEAD_WINDOWS: 720,
      EMAIL_JOB_ATTEMPTS: 3,
      EMAIL_JOB_BACKOFF_MS: 5000,
      MAX_RECIPIENTS_PER_CAMPAIGN: 10000,
      BULL_BOARD_PATH: '/admin/queues',
      ES_EMAILS_INDEX: 'emails',
      ES_REQUEST_TIMEOUT_MS: 10000,
      SEARCH_JOB_ATTEMPTS: 50,
      SEARCH_JOB_BACKOFF_MS: 2000,
      SEARCH_JOB_BACKOFF_MAX_MS: 60000,
      SEARCH_WORKER_CONCURRENCY: 2,
      SEARCH_DEFAULT_PAGE_SIZE: 20,
      SEARCH_MAX_PAGE_SIZE: 100,
      SEARCH_MAX_QUERY_LENGTH: 200,
      SEARCH_MAX_RESULTS: 10000,
      LIST_DEFAULT_PAGE_SIZE: 25,
      LIST_MAX_PAGE_SIZE: 100,
    });
  });

  it('coerces numeric strings', () => {
    const env = parseEnv({ ...valid, WORKER_CONCURRENCY: '8', RATE_LIMIT_WINDOW_SECONDS: '60' });
    expect(env.WORKER_CONCURRENCY).toBe(8);
    expect(env.RATE_LIMIT_WINDOW_SECONDS).toBe(60);
  });

  it('names every missing required variable', () => {
    const problems = problemsFor({});
    for (const name of [
      'SESSION_SECRET',
      'ENCRYPTION_KEY',
      'DATABASE_URL',
      'REDIS_URL',
      'ELASTICSEARCH_URL',
      'GOOGLE_CLIENT_ID',
      'GOOGLE_CLIENT_SECRET',
    ]) {
      expect(problems).toContain(`${name}: is required but missing`);
    }
  });

  it('treats a blank value as missing', () => {
    expect(problemsFor({ ...valid, SESSION_SECRET: '   ' })).toContain(
      'SESSION_SECRET: is required but missing',
    );
  });

  it('rejects a bad ENCRYPTION_KEY without echoing it', () => {
    const bad = 'not-a-valid-key-do-not-print-me';
    const problems = problemsFor({ ...valid, ENCRYPTION_KEY: bad });
    expect(problems.some((p) => p.startsWith('ENCRYPTION_KEY:'))).toBe(true);
    expect(problems.join('\n')).not.toContain(bad);
  });

  it('rejects a short SESSION_SECRET without echoing it', () => {
    const bad = 'too-short-secret';
    const problems = problemsFor({ ...valid, SESSION_SECRET: bad });
    expect(problems.some((p) => p.startsWith('SESSION_SECRET:'))).toBe(true);
    expect(problems.join('\n')).not.toContain(bad);
  });

  it('rejects non-positive limits and names the variable', () => {
    expect(problemsFor({ ...valid, WORKER_CONCURRENCY: '0' }).join('\n')).toContain(
      'WORKER_CONCURRENCY',
    );
    expect(problemsFor({ ...valid, MAX_EMAILS_PER_HOUR_PER_SENDER: '-5' }).join('\n')).toContain(
      'MAX_EMAILS_PER_HOUR_PER_SENDER',
    );
  });

  it('rejects non-positive search limits and names the variable', () => {
    for (const name of [
      'SEARCH_MAX_PAGE_SIZE',
      'SEARCH_JOB_ATTEMPTS',
      'SEARCH_JOB_BACKOFF_MS',
      'SEARCH_MAX_RESULTS',
      'ES_REQUEST_TIMEOUT_MS',
    ]) {
      expect(problemsFor({ ...valid, [name]: '0' }).join('\n'), name).toContain(`${name}:`);
    }
  });

  it('allows the minimum send gap to be zero', () => {
    expect(parseEnv({ ...valid, MIN_DELAY_BETWEEN_SENDS_MS: '0' }).MIN_DELAY_BETWEEN_SENDS_MS).toBe(
      0,
    );
  });

  it('rejects a wrong URL scheme', () => {
    expect(problemsFor({ ...valid, DATABASE_URL: 'mysql://localhost/db' }).join('\n')).toContain(
      'DATABASE_URL',
    );
  });

  it('rejects a Bull Board path that is not absolute', () => {
    expect(problemsFor({ ...valid, BULL_BOARD_PATH: 'admin' }).join('\n')).toContain(
      'BULL_BOARD_PATH',
    );
  });

  it('leaves Slack optional so a checkout without Slack still boots', () => {
    const env = parseEnv(valid);
    expect(env.SLACK_CLIENT_ID).toBeUndefined();
    expect(env.SLACK_CLIENT_SECRET).toBeUndefined();
    expect(env.SLACK_REDIRECT_URI).toBeUndefined();
  });

  it('requires the Google credentials and defaults the redirect URI', () => {
    expect(parseEnv(valid).GOOGLE_REDIRECT_URI).toBe(
      'http://localhost:4000/api/auth/google/callback',
    );
    expect(problemsFor({ ...valid, GOOGLE_CLIENT_ID: '' })).toContain(
      'GOOGLE_CLIENT_ID: is required but missing',
    );
  });

  it('treats the unfilled .env.example Slack redirect placeholder as unset', () => {
    const env = parseEnv({
      ...valid,
      SLACK_REDIRECT_URI: 'https://<your-ngrok-dev-domain>/api/integrations/slack/callback',
    });
    expect(env.SLACK_REDIRECT_URI).toBeUndefined();
  });

  it('accepts a real Slack redirect URL', () => {
    const url = 'https://abc123.ngrok-free.dev/api/integrations/slack/callback';
    expect(parseEnv({ ...valid, SLACK_REDIRECT_URI: url }).SLACK_REDIRECT_URI).toBe(url);
  });
});

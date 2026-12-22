import { defineConfig } from 'vitest/config';
import { TEST_DATABASE_URL, assertTestDatabase } from './test/testDb.js';

assertTestDatabase(TEST_DATABASE_URL);

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    environment: 'node',
    globalSetup: ['./test/globalSetup.ts'],
    // Test files share one Postgres database and one Redis, and several of them assert on
    // exact rows ("rotate across all senders"), so they run one after another.
    fileParallelism: false,
    // Some tests wait for real delayed jobs (a dozen emails at a 1 s gap take about 11 s).
    testTimeout: 30_000,
    // Format-valid fixtures so modules that import the env singleton can load in tests. They
    // are not real credentials. Nothing here talks to Google: tests only build the authorize
    // URL (pure computation) and exercise our own code around it.
    env: {
      NODE_ENV: 'test',
      LOG_LEVEL: 'silent',
      // Tests use their own BullMQ prefix so they can never touch (or be consumed by) the dev queues.
      QUEUE_PREFIX: 'bull-test',
      REDIS_KEY_PREFIX: 'ri-test',
      FRONTEND_URL: 'http://localhost:5173',
      SESSION_SECRET: 'test-only-session-secret-0123456789abcdef',
      ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64'),
      DATABASE_URL: TEST_DATABASE_URL,
      REDIS_URL: 'redis://localhost:6379',
      ELASTICSEARCH_URL: 'http://localhost:9200',
      // Its own index, so tests never touch the development one.
      ES_EMAILS_INDEX: 'emails-test',
      SEARCH_JOB_ATTEMPTS: '6',
      SEARCH_JOB_BACKOFF_MS: '100',
      SEARCH_JOB_BACKOFF_MAX_MS: '400',
      GOOGLE_CLIENT_ID: 'test-client-id.apps.googleusercontent.com',
      GOOGLE_CLIENT_SECRET: 'test-client-secret',
      GOOGLE_REDIRECT_URI: 'http://localhost:4000/api/auth/google/callback',
      // Small, fast limits so the tests can hit them cheaply.
      MIN_DELAY_BETWEEN_SENDS_MS: '1000',
      // Short windows so a test can watch the hourly limit roll over within seconds.
      RATE_LIMIT_WINDOW_SECONDS: '4',
      MAX_RECIPIENTS_PER_CAMPAIGN: '50',
      MAX_EMAILS_PER_HOUR_PER_SENDER: '200',
      WORKER_CONCURRENCY: '3',
      EMAIL_JOB_ATTEMPTS: '2',
      EMAIL_JOB_BACKOFF_MS: '200',
      NOTIFICATION_JOB_ATTEMPTS: '3',
      NOTIFICATION_JOB_BACKOFF_MS: '100',
      // Slack is configured in tests so the install routes can be exercised. These values are
      // fixtures: no test calls Slack's real OAuth.
      SLACK_CLIENT_ID: '1234567890.0987654321',
      SLACK_CLIENT_SECRET: 'test-slack-client-secret',
      SLACK_REDIRECT_URI: 'https://example.ngrok-free.dev/api/integrations/slack/callback',
      REQUEST_BODY_LIMIT: '1mb',
      // A fixture scrape token for the /metrics tests (32+ characters, not a real secret).
      METRICS_TOKEN: 'test-metrics-token-0123456789abcdef',
      MAINTENANCE_INTERVAL_SECONDS: '60',
    },
  },
});

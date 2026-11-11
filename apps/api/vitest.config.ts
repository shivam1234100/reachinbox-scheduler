import { defineConfig } from 'vitest/config';
import { TEST_DATABASE_URL, assertTestDatabase } from './test/testDb.js';

assertTestDatabase(TEST_DATABASE_URL);

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    environment: 'node',
    globalSetup: ['./test/globalSetup.ts'],
    // Format-valid fixtures so modules that import the env singleton can load in tests. They
    // are not real credentials. Nothing here talks to Google: tests only build the authorize
    // URL (pure computation) and exercise our own code around it.
    env: {
      NODE_ENV: 'test',
      LOG_LEVEL: 'silent',
      FRONTEND_URL: 'http://localhost:5173',
      SESSION_SECRET: 'test-only-session-secret-0123456789abcdef',
      ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64'),
      DATABASE_URL: TEST_DATABASE_URL,
      REDIS_URL: 'redis://localhost:6379',
      ELASTICSEARCH_URL: 'http://localhost:9200',
      GOOGLE_CLIENT_ID: 'test-client-id.apps.googleusercontent.com',
      GOOGLE_CLIENT_SECRET: 'test-client-secret',
      GOOGLE_REDIRECT_URI: 'http://localhost:4000/api/auth/google/callback',
    },
  },
});

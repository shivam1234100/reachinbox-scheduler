import { Router } from 'express';
import { env } from '../../config/env.js';
import { pool } from '../../db/client.js';
import { es } from '../../lib/elastic.js';
import { describeError } from '../../lib/errors.js';
import { logger } from '../../lib/logger.js';
import { redis } from '../../lib/redis.js';
import { withTimeout } from '../../lib/timeout.js';

export type CheckName = 'db' | 'redis' | 'es';
export type CheckStatus = 'ok' | 'down';
export type HealthChecks = Record<CheckName, CheckStatus>;

const probes: Record<CheckName, () => Promise<void>> = {
  db: async () => {
    await pool.query('select 1');
  },
  redis: async () => {
    const reply = await redis.ping();
    if (reply !== 'PONG') throw new Error(`unexpected reply: ${reply}`);
  },
  es: async () => {
    const up = await es.ping({}, { requestTimeout: env.HEALTH_CHECK_TIMEOUT_MS, maxRetries: 0 });
    if (!up) throw new Error('ping returned false');
  },
};

/** Probes every dependency in parallel. Never rejects: a failing probe is reported as "down". */
export async function runHealthChecks(): Promise<HealthChecks> {
  const names = Object.keys(probes) as CheckName[];
  const results = await Promise.all(
    names.map(async (name): Promise<[CheckName, CheckStatus]> => {
      try {
        await withTimeout(probes[name](), env.HEALTH_CHECK_TIMEOUT_MS, name);
        return [name, 'ok'];
      } catch (err) {
        logger.warn({ check: name, err: describeError(err) }, 'health check failed');
        return [name, 'down'];
      }
    }),
  );
  return Object.fromEntries(results) as HealthChecks;
}

export const healthRouter = Router();

healthRouter.get('/health', async (_req, res) => {
  const checks = await runHealthChecks();
  const healthy = Object.values(checks).every((status) => status === 'ok');
  res.status(healthy ? 200 : 503).json({
    status: healthy ? 'ok' : 'degraded',
    uptimeSeconds: Math.round(process.uptime()),
    checks,
  });
});

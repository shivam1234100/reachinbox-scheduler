import { env } from '../config/env.js';
import { logger } from './logger.js';

export interface Closer {
  name: string;
  close: () => Promise<unknown> | unknown;
}

/**
 * Graceful shutdown on SIGINT / SIGTERM. Closers run in the order given (stop taking work
 * first, then close connections). A second signal, or SHUTDOWN_TIMEOUT_MS passing, forces exit.
 */
export function registerShutdown(service: string, closers: Closer[]): void {
  let shuttingDown = false;

  const shutdown = async (signal: NodeJS.Signals): Promise<void> => {
    if (shuttingDown) {
      logger.warn({ service, signal }, 'second signal received, forcing exit');
      process.exit(1);
    }
    shuttingDown = true;
    logger.info({ service, signal }, 'shutting down, waiting for in-flight work');

    const force = setTimeout(() => {
      logger.error(
        { service, timeoutMs: env.SHUTDOWN_TIMEOUT_MS },
        'shutdown timed out, forcing exit',
      );
      process.exit(1);
    }, env.SHUTDOWN_TIMEOUT_MS);
    force.unref();

    let failed = false;
    for (const closer of closers) {
      try {
        await closer.close();
        logger.debug({ service, closer: closer.name }, 'closed');
      } catch (err) {
        failed = true;
        logger.error({ service, closer: closer.name, err }, 'close failed');
      }
    }

    clearTimeout(force);
    logger.info({ service }, 'shutdown complete');
    process.exit(failed ? 1 : 0);
  };

  process.on('SIGINT', (signal) => void shutdown(signal));
  process.on('SIGTERM', (signal) => void shutdown(signal));
}

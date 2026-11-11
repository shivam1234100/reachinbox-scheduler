import { env } from '../config/env.js';
import { logger } from './logger.js';

/**
 * One Ctrl+C reaches a process twice under `npm run dev`: the terminal signals the whole process
 * group, and concurrently/tsx relay the signal as well. Signals this close together are the same
 * press, not an impatient second one.
 */
export const DUPLICATE_SIGNAL_WINDOW_MS = 1000;

/** True when a later signal is just the same Ctrl+C arriving by a second route. */
export const isDuplicateSignal = (firstSignalAt: number, now: number): boolean =>
  now - firstSignalAt < DUPLICATE_SIGNAL_WINDOW_MS;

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
  let firstSignalAt = 0;

  const shutdown = async (signal: NodeJS.Signals): Promise<void> => {
    if (shuttingDown) {
      if (isDuplicateSignal(firstSignalAt, Date.now())) return; // the same press, ignore it
      logger.warn({ service, signal }, 'second signal received, forcing exit');
      process.exit(1);
    }
    shuttingDown = true;
    firstSignalAt = Date.now();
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

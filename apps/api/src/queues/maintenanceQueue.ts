import { Queue } from 'bullmq';
import type { Redis } from 'ioredis';
import { env } from '../config/env.js';
import { closeRedis, createBullConnection } from './connection.js';

export const MAINTENANCE_QUEUE = 'maintenance';
export const MAINTENANCE_SWEEP_JOB = 'sweep';

/** The slot this sweep belongs to (epoch ms / interval). It only makes the job id unique. */
export interface MaintenanceJobData {
  slot: number;
}

const ONE_DAY_S = 24 * 60 * 60;

let queue: Queue<MaintenanceJobData> | undefined;
let connection: Redis | undefined;

/** Created on first use, so importing this module opens no Redis connection. */
export function getMaintenanceQueue(): Queue<MaintenanceJobData> {
  if (!queue) {
    connection = createBullConnection('reachinbox-queue-maintenance');
    queue = new Queue<MaintenanceJobData>(MAINTENANCE_QUEUE, {
      connection,
      prefix: env.QUEUE_PREFIX,
      defaultJobOptions: {
        // A sweep that fails is simply replaced by the next one in the chain.
        attempts: 1,
        // Kept for a day so a second worker adding the same slot id is ignored, not re-run.
        removeOnComplete: { age: ONE_DAY_S },
        removeOnFail: { age: 7 * ONE_DAY_S },
      },
    });
    queue.on('error', () => {
      // Connection errors are already logged once per outage by the connection itself.
    });
  }
  return queue;
}

/** `sweep-<slot>`: one job per interval, whichever worker adds it first. */
export const sweepJobId = (slot: number): string => `sweep-${slot}`;

/**
 * Schedules the sweep for the NEXT interval as a BullMQ delayed job. There is no cron and no
 * timer: each sweep schedules the following one, and every worker calls this on boot so a broken
 * chain heals itself. The job id is derived from the slot, so any number of workers calling this
 * in the same interval still produce exactly one job.
 */
export async function scheduleNextSweep(now = Date.now()): Promise<number> {
  const intervalMs = env.MAINTENANCE_INTERVAL_SECONDS * 1000;
  const slot = Math.floor(now / intervalMs) + 1;
  await getMaintenanceQueue().add(
    MAINTENANCE_SWEEP_JOB,
    { slot },
    { jobId: sweepJobId(slot), delay: Math.max(0, slot * intervalMs - now) },
  );
  return slot;
}

export async function closeMaintenanceQueue(): Promise<void> {
  const closing = queue;
  const closingConnection = connection;
  queue = undefined;
  connection = undefined;
  await closing?.close();
  if (closingConnection) await closeRedis(closingConnection);
}

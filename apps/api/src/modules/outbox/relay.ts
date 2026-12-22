import { and, asc, eq, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../../db/client.js';
import { outbox, type OutboxRow } from '../../db/schema.js';
import { describeError } from '../../lib/errors.js';
import { logger } from '../../lib/logger.js';

/**
 * The transactional outbox. A change that must ALSO reach Redis (queue jobs) writes an outbox row
 * in the same Postgres transaction as the change itself. Committing the change therefore
 * guarantees the follow-up is recorded; the relay then performs it and marks the row processed.
 * If Redis is down or the process dies first, the row stays pending and the maintenance sweep
 * relays it later. Every handler is idempotent, so relaying twice is harmless.
 */
export const OUTBOX_ENQUEUE_CAMPAIGN = 'enqueue-campaign';

const payloadSchemas = {
  [OUTBOX_ENQUEUE_CAMPAIGN]: z.object({ campaignId: z.uuid() }),
} as const;

export type OutboxKind = keyof typeof payloadSchemas;

type Handlers = {
  [K in OutboxKind]: (payload: z.infer<(typeof payloadSchemas)[K]>) => Promise<void>;
};

let handlers: Handlers | undefined;

/**
 * The relay's handlers are registered by the code that owns each kind (campaigns registers
 * enqueue-campaign). That keeps this module free of import cycles.
 */
export function registerOutboxHandlers(value: Handlers): void {
  handlers = value;
}

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/** Records a follow-up inside the caller's transaction. Returns the row id. */
export async function addToOutbox<K extends OutboxKind>(
  tx: Tx,
  kind: K,
  payload: z.infer<(typeof payloadSchemas)[K]>,
): Promise<number> {
  const [row] = await tx.insert(outbox).values({ kind, payload }).returning({ id: outbox.id });
  if (!row) throw new Error('outbox insert returned no row');
  return row.id;
}

const MAX_ERROR_LENGTH = 500;

async function perform(row: Pick<OutboxRow, 'kind' | 'payload'>): Promise<void> {
  if (!handlers) throw new Error('outbox handlers are not registered');
  const kind = row.kind as OutboxKind;
  const schema = payloadSchemas[kind];
  if (!schema) throw new Error(`unknown outbox kind: ${row.kind}`);
  await handlers[kind](schema.parse(row.payload));
}

async function markProcessed(id: number): Promise<void> {
  await db
    .update(outbox)
    .set({ processedAt: sql`now()`, attempts: sql`${outbox.attempts} + 1`, lastError: null })
    .where(and(eq(outbox.id, id), isNull(outbox.processedAt)));
}

async function markAttemptFailed(id: number, err: unknown): Promise<void> {
  await db
    .update(outbox)
    .set({
      attempts: sql`${outbox.attempts} + 1`,
      lastError: describeError(err).slice(0, MAX_ERROR_LENGTH),
    })
    .where(eq(outbox.id, id));
}

/**
 * Relays one entry right after its transaction committed (the fast path). Returns false when it
 * could not be relayed now; the entry stays pending and the sweep retries it. Never throws.
 */
export async function relayNow(id: number): Promise<boolean> {
  try {
    const [row] = await db
      .select()
      .from(outbox)
      .where(and(eq(outbox.id, id), isNull(outbox.processedAt)))
      .limit(1);
    if (!row) return true; // already relayed by someone else
    await perform(row);
    await markProcessed(id);
    return true;
  } catch (err) {
    logger.warn({ outboxId: id, err: describeError(err) }, 'outbox relay deferred to the sweep');
    await markAttemptFailed(id, err).catch(() => undefined);
    return false;
  }
}

export interface RelaySummary {
  relayed: number;
  failed: number;
}

const RELAY_BATCH = 100;

/**
 * Relays every pending entry, oldest first. Rows are locked with FOR UPDATE SKIP LOCKED, so two
 * workers sweeping at the same moment never relay the same entry at once.
 */
export async function relayPending(): Promise<RelaySummary> {
  const summary: RelaySummary = { relayed: 0, failed: 0 };
  for (;;) {
    const batch = await db.transaction(async (tx) => {
      const rows = await tx
        .select()
        .from(outbox)
        .where(isNull(outbox.processedAt))
        .orderBy(asc(outbox.id))
        .limit(RELAY_BATCH)
        .for('update', { skipLocked: true });
      let progressed = 0;
      for (const row of rows) {
        try {
          await perform(row);
          await tx
            .update(outbox)
            .set({
              processedAt: sql`now()`,
              attempts: sql`${outbox.attempts} + 1`,
              lastError: null,
            })
            .where(eq(outbox.id, row.id));
          summary.relayed += 1;
          progressed += 1;
        } catch (err) {
          summary.failed += 1;
          await tx
            .update(outbox)
            .set({
              attempts: sql`${outbox.attempts} + 1`,
              lastError: describeError(err).slice(0, MAX_ERROR_LENGTH),
            })
            .where(eq(outbox.id, row.id));
        }
      }
      return { size: rows.length, progressed };
    });
    // Stop when the queue is drained, or when nothing could be relayed (Redis is still down).
    if (batch.size < RELAY_BATCH || batch.progressed === 0) return summary;
  }
}

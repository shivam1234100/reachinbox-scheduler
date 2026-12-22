import type {
  CampaignSummary,
  CreateCampaignResponse,
  EmailStatus,
  createCampaignSchema,
} from '@reachinbox/shared';
import { EMAIL_STATUSES } from '@reachinbox/shared';
import { and, asc, count, eq, gt, max, min } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import type { z } from 'zod';
import { env } from '../../config/env.js';
import { db } from '../../db/client.js';
import { campaigns, emails, type Campaign } from '../../db/schema.js';
import { AppError } from '../../lib/errors.js';
import { enqueueEmails, jobIdFor } from '../../queues/emailQueue.js';
import {
  OUTBOX_ENQUEUE_CAMPAIGN,
  addToOutbox,
  registerOutboxHandlers,
  relayNow,
} from '../outbox/relay.js';
import { notifySearchIndex } from '../search/sync.js';
import { findActiveSender, listActiveSenders } from '../senders/repo.js';
import { assignSenders, effectiveGapMs, planTimes } from './planner.js';

export type CreateCampaignInput = z.output<ReturnType<typeof createCampaignSchema>>;

export interface CreateCampaignResult {
  /** true when an Idempotency-Key matched an existing campaign (HTTP 200 instead of 201). */
  replayed: boolean;
  body: CreateCampaignResponse;
}

/** Spec section 7: emails are inserted in multi-row chunks of 1,000. */
const INSERT_CHUNK = 1000;

const IDEMPOTENCY_CONSTRAINT = 'campaigns_user_idempotency_key_uq';

/** Postgres error 23505 on a named constraint, whether or not drizzle wrapped the pg error. */
function isUniqueViolation(err: unknown, constraint: string): boolean {
  for (let current = err, depth = 0; current && depth < 3; depth += 1) {
    const {
      code,
      constraint: name,
      cause,
    } = current as {
      code?: string;
      constraint?: string;
      cause?: unknown;
    };
    if (code === '23505' && name === constraint) return true;
    current = cause;
  }
  return false;
}

async function findByIdempotencyKey(userId: string, key: string): Promise<Campaign | undefined> {
  const [row] = await db
    .select()
    .from(campaigns)
    .where(and(eq(campaigns.userId, userId), eq(campaigns.idempotencyKey, key)))
    .limit(1);
  return row;
}

/** Totals and the planned time range of an existing campaign, read back from its emails. */
async function describeExisting(campaign: Campaign): Promise<CreateCampaignResponse> {
  const [row] = await db
    .select({
      total: count(),
      first: min(emails.originalScheduledAt),
      last: max(emails.originalScheduledAt),
    })
    .from(emails)
    .where(eq(emails.campaignId, campaign.id));

  return {
    campaignId: campaign.id,
    totalScheduled: row?.total ?? 0,
    duplicatesRemoved: null, // not recorded, so we do not guess
    firstScheduledAt: (row?.first ?? campaign.startAt).toISOString(),
    lastScheduledAt: (row?.last ?? campaign.startAt).toISOString(),
  };
}

/**
 * (Re-)adds the BullMQ jobs for a campaign's emails that are still waiting to be sent. Safe to
 * repeat: job ids are deterministic and BullMQ ignores ids that already exist.
 */
export async function ensureCampaignEnqueued(campaignId: string): Promise<void> {
  let after: string | undefined;
  for (;;) {
    const rows = await db
      .select({ id: emails.id, jobId: emails.jobId, scheduledAt: emails.scheduledAt })
      .from(emails)
      .where(
        and(
          eq(emails.campaignId, campaignId),
          eq(emails.status, 'scheduled'),
          after ? gt(emails.id, after) : undefined,
        ),
      )
      .orderBy(asc(emails.id))
      .limit(INSERT_CHUNK);
    if (rows.length === 0) return;

    await enqueueEmails(
      rows.map((r) => ({ emailId: r.id, jobId: r.jobId, scheduledAt: r.scheduledAt })),
    );
    after = rows[rows.length - 1]!.id;
  }
}

registerOutboxHandlers({
  [OUTBOX_ENQUEUE_CAMPAIGN]: ({ campaignId }) => ensureCampaignEnqueued(campaignId),
});

/** Queues every email of a campaign for the search index (idempotent: the index just re-syncs). */
async function indexCampaign(campaignId: string): Promise<void> {
  let after: string | undefined;
  for (;;) {
    const rows = await db
      .select({ id: emails.id })
      .from(emails)
      .where(and(eq(emails.campaignId, campaignId), after ? gt(emails.id, after) : undefined))
      .orderBy(asc(emails.id))
      .limit(INSERT_CHUNK);
    if (rows.length === 0) return;
    await notifySearchIndex(rows.map((r) => r.id));
    after = rows[rows.length - 1]!.id;
  }
}

async function replay(campaign: Campaign): Promise<CreateCampaignResult> {
  // The first attempt may have been saved but never queued (Redis was down), so finish the job.
  await ensureCampaignEnqueued(campaign.id);
  await indexCampaign(campaign.id);
  return { replayed: true, body: await describeExisting(campaign) };
}

/** Which sender ids a campaign draws from, or a clear client error. */
async function resolveSenderIds(input: CreateCampaignInput): Promise<string[]> {
  if (input.senderMode === 'single') {
    const sender = input.senderId ? await findActiveSender(input.senderId) : undefined;
    if (!sender)
      throw new AppError(400, 'SENDER_NOT_FOUND', 'That sender does not exist or is inactive');
    return [sender.id];
  }
  const active = await listActiveSenders();
  if (active.length === 0) {
    throw new AppError(
      409,
      'NO_ACTIVE_SENDERS',
      'There are no active senders. Run "npm run senders:create" first.',
    );
  }
  return active.map((s) => s.id);
}

/**
 * Spec section 7. Validate (done by the caller) → idempotency check → plan times → assign
 * senders → persist in ONE transaction, together with an outbox entry → enqueue AFTER commit.
 * The outbox entry guarantees the enqueue happens even if Redis is down or the API dies right
 * after the commit: the maintenance sweep relays whatever is still pending.
 */
export async function createCampaign(
  userId: string,
  input: CreateCampaignInput,
  idempotencyKey: string | null,
  now: Date = new Date(),
): Promise<CreateCampaignResult> {
  if (idempotencyKey) {
    const existing = await findByIdempotencyKey(userId, idempotencyKey);
    if (existing) return replay(existing);
  }

  const senderIds = await resolveSenderIds(input);
  const total = input.recipients.length;
  const gapMs = effectiveGapMs(input.delayBetweenSeconds, env.MIN_DELAY_BETWEEN_SENDS_MS);
  const times = planTimes({ startAt: input.startAt, now, count: total, gapMs });
  const assigned = assignSenders(input.senderMode, senderIds, total);

  const campaignId = randomUUID();
  const rows = input.recipients.map((recipient, i) => {
    const id = randomUUID();
    return {
      id,
      campaignId,
      userId,
      senderId: assigned[i]!,
      recipient,
      subject: input.subject,
      scheduledAt: times[i]!,
      originalScheduledAt: times[i]!,
      jobId: jobIdFor(id),
    };
  });

  let outboxId: number;
  try {
    outboxId = await db.transaction(async (tx) => {
      await tx.insert(campaigns).values({
        id: campaignId,
        userId,
        subject: input.subject,
        body: input.body,
        senderMode: input.senderMode,
        senderId: input.senderMode === 'single' ? senderIds[0]! : null,
        startAt: times[0]!,
        delayBetweenMs: Math.round(input.delayBetweenSeconds * 1000),
        hourlyLimit: input.hourlyLimit,
        totalRecipients: total,
        idempotencyKey,
      });
      for (let i = 0; i < rows.length; i += INSERT_CHUNK) {
        await tx.insert(emails).values(rows.slice(i, i + INSERT_CHUNK));
      }
      return addToOutbox(tx, OUTBOX_ENQUEUE_CAMPAIGN, { campaignId });
    });
  } catch (err) {
    // Two identical submissions raced past the lookup above. The unique constraint let exactly
    // one win, so hand the loser the winner's campaign.
    if (idempotencyKey && isUniqueViolation(err, IDEMPOTENCY_CONSTRAINT)) {
      const winner = await findByIdempotencyKey(userId, idempotencyKey);
      if (winner) return replay(winner);
    }
    throw err;
  }

  // After commit: relay the outbox entry now (the usual case, a few milliseconds). If Redis is
  // down, the entry stays pending and the maintenance sweep queues the emails shortly; the
  // campaign is already safe in Postgres, so the request still succeeds. Planned times do not
  // move, so emails due before the sweep simply go out a little late, in order.
  await relayNow(outboxId);

  // The campaign is saved (and normally queued). Now make it searchable. This never fails the
  // request: search is a projection, and `npm run es:reindex` rebuilds it.
  await notifySearchIndex(rows.map((r) => r.id));

  return {
    replayed: false,
    body: {
      campaignId,
      totalScheduled: total,
      duplicatesRemoved: input.duplicatesRemoved,
      firstScheduledAt: times[0]!.toISOString(),
      lastScheduledAt: times[total - 1]!.toISOString(),
    },
  };
}

/** Summary with counts by status. Scoped to the owner: someone else's id is simply "not found". */
export async function getCampaignSummary(
  userId: string,
  campaignId: string,
): Promise<CampaignSummary | undefined> {
  const [campaign] = await db
    .select()
    .from(campaigns)
    .where(and(eq(campaigns.id, campaignId), eq(campaigns.userId, userId)))
    .limit(1);
  if (!campaign) return undefined;

  const grouped = await db
    .select({ status: emails.status, total: count() })
    .from(emails)
    .where(eq(emails.campaignId, campaignId))
    .groupBy(emails.status);

  const counts = Object.fromEntries(EMAIL_STATUSES.map((s) => [s, 0])) as Record<
    EmailStatus,
    number
  >;
  for (const row of grouped) counts[row.status] = row.total;

  return {
    id: campaign.id,
    subject: campaign.subject,
    senderMode: campaign.senderMode,
    senderId: campaign.senderId,
    startAt: campaign.startAt.toISOString(),
    delayBetweenMs: campaign.delayBetweenMs,
    hourlyLimit: campaign.hourlyLimit,
    totalRecipients: campaign.totalRecipients,
    createdAt: campaign.createdAt.toISOString(),
    counts,
  };
}

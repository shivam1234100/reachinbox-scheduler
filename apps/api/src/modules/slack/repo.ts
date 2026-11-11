import type { SlackStatus } from '@reachinbox/shared';
import { eq, sql } from 'drizzle-orm';
import { db } from '../../db/client.js';
import { slackConnections, type SlackConnection } from '../../db/schema.js';
import { encrypt } from '../../lib/crypto.js';

export async function findConnection(userId: string): Promise<SlackConnection | undefined> {
  const [row] = await db
    .select()
    .from(slackConnections)
    .where(eq(slackConnections.userId, userId))
    .limit(1);
  return row;
}

export interface NewConnection {
  userId: string;
  teamId: string;
  teamName: string;
  channel: string;
  channelId: string;
  /** Plain text. Both secrets are encrypted here, before they touch the database. */
  webhookUrl: string;
  accessToken: string;
  scope: string;
}

/**
 * One connection per user. Connecting again (for example to pick another channel) replaces the
 * old one and makes it active, so reconnecting after a disconnect or a revoked webhook just works.
 */
export async function upsertConnection(input: NewConnection): Promise<SlackConnection> {
  const values = {
    userId: input.userId,
    teamId: input.teamId,
    teamName: input.teamName,
    channel: input.channel,
    channelId: input.channelId,
    webhookUrlEnc: encrypt(input.webhookUrl),
    accessTokenEnc: encrypt(input.accessToken),
    scope: input.scope,
    status: 'active' as const,
  };
  const [row] = await db
    .insert(slackConnections)
    .values(values)
    .onConflictDoUpdate({
      target: slackConnections.userId,
      set: { ...values, connectedAt: sql`now()`, updatedAt: sql`now()` },
    })
    .returning();
  if (!row) throw new Error('upsert returned no row');
  return row;
}

/** The webhook is dead (Slack said so). Keep the row, so the UI can say "reconnect". */
export async function markRevoked(userId: string): Promise<void> {
  await db
    .update(slackConnections)
    .set({ status: 'revoked', updatedAt: sql`now()` })
    .where(eq(slackConnections.userId, userId));
}

export async function deleteConnection(userId: string): Promise<void> {
  await db.delete(slackConnections).where(eq(slackConnections.userId, userId));
}

/** Only an active connection counts as connected. Never includes the webhook or the token. */
export function toStatus(
  connection: SlackConnection | undefined,
  configured: boolean,
): SlackStatus {
  const active = connection?.status === 'active' ? connection : undefined;
  return {
    configured,
    connected: active !== undefined,
    teamName: active?.teamName ?? null,
    channel: active?.channel ?? null,
    connectedAt: active?.connectedAt.toISOString() ?? null,
  };
}

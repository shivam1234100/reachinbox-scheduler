import { and, eq, gt, isNull, lt, or, sql } from 'drizzle-orm';
import { db } from '../../db/client.js';
import { sessions, users, type User } from '../../db/schema.js';
import { SESSION_TTL_SECONDS, signSession } from './session.js';

const MAX_USER_AGENT_LENGTH = 300;

/**
 * Creates the session row for a login and returns the signed cookie value. The row and the JWT
 * expire together.
 */
export async function issueSession(
  userId: string,
  userAgent: string | null = null,
  now: Date = new Date(),
): Promise<string> {
  const [row] = await db
    .insert(sessions)
    .values({
      userId,
      expiresAt: new Date(now.getTime() + SESSION_TTL_SECONDS * 1000),
      userAgent: userAgent?.slice(0, MAX_USER_AGENT_LENGTH) ?? null,
    })
    .returning({ id: sessions.id });
  if (!row) throw new Error('session insert returned no row');
  return signSession({ userId, sessionId: row.id }, now);
}

/**
 * The user behind a live session, or undefined when the session was revoked, has expired, does
 * not exist, or belongs to someone else. One indexed lookup per request.
 */
export async function findSessionUser(
  sessionId: string,
  userId: string,
): Promise<User | undefined> {
  const [row] = await db
    .select({ user: users })
    .from(sessions)
    .innerJoin(users, eq(sessions.userId, users.id))
    .where(
      and(
        eq(sessions.id, sessionId),
        eq(sessions.userId, userId),
        isNull(sessions.revokedAt),
        gt(sessions.expiresAt, sql`now()`),
      ),
    )
    .limit(1);
  return row?.user;
}

/** Ends one session (logout). */
export async function revokeSession(sessionId: string): Promise<void> {
  await db
    .update(sessions)
    .set({ revokedAt: sql`now()` })
    .where(and(eq(sessions.id, sessionId), isNull(sessions.revokedAt)));
}

/** Ends every session of a user ("log out everywhere"). Returns how many were live. */
export async function revokeAllSessions(userId: string): Promise<number> {
  const revoked = await db
    .update(sessions)
    .set({ revokedAt: sql`now()` })
    .where(and(eq(sessions.userId, userId), isNull(sessions.revokedAt)))
    .returning({ id: sessions.id });
  return revoked.length;
}

/** Housekeeping for the maintenance sweep: drops sessions that ended more than a day ago. */
export async function deleteEndedSessions(): Promise<number> {
  const deleted = await db
    .delete(sessions)
    .where(
      or(
        lt(sessions.expiresAt, sql`now() - interval '1 day'`),
        lt(sessions.revokedAt, sql`now() - interval '1 day'`),
      ),
    )
    .returning({ id: sessions.id });
  return deleted.length;
}

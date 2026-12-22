import type { MeResponse, UserRole } from '@reachinbox/shared';
import { eq, sql } from 'drizzle-orm';
import { env } from '../../config/env.js';
import { db } from '../../db/client.js';
import { users, type User } from '../../db/schema.js';

export interface GoogleProfile {
  sub: string;
  email: string;
  name: string;
  picture: string | null;
}

export async function findUserById(id: string): Promise<User | undefined> {
  const [row] = await db.select().from(users).where(eq(users.id, id)).limit(1);
  return row;
}

/** Whether ADMIN_EMAILS lists this address (case-insensitive). */
export const isConfiguredAdmin = (email: string, admins: readonly string[] = env.ADMIN_EMAILS) =>
  admins.includes(email.trim().toLowerCase());

/**
 * Creates the user on first login and refreshes their Google profile on every later one. An
 * address in ADMIN_EMAILS is made admin. Login never demotes anyone: a role given with
 * `npm run users:role` stays until it is changed the same way.
 */
export async function upsertGoogleUser(
  profile: GoogleProfile,
  admins: readonly string[] = env.ADMIN_EMAILS,
): Promise<User> {
  const now = new Date();
  const admin = isConfiguredAdmin(profile.email, admins);
  const [row] = await db
    .insert(users)
    .values({
      googleSub: profile.sub,
      email: profile.email,
      name: profile.name,
      avatarUrl: profile.picture,
      role: admin ? 'admin' : 'user',
      lastLoginAt: now,
    })
    .onConflictDoUpdate({
      target: users.googleSub,
      set: {
        email: profile.email,
        name: profile.name,
        avatarUrl: profile.picture,
        lastLoginAt: now,
        ...(admin ? { role: sql`'admin'::user_role` } : {}),
      },
    })
    .returning();
  if (!row) throw new Error('upsert returned no row');
  return row;
}

/** The public shape of a user. Never expose google_sub or other internals. */
export const toMe = (user: User): MeResponse => ({
  id: user.id,
  name: user.name,
  email: user.email,
  avatarUrl: user.avatarUrl,
  role: user.role,
});

/** For `npm run users:role`. Returns the updated user, or undefined when nobody has that email. */
export async function setRoleByEmail(email: string, role: UserRole): Promise<User | undefined> {
  const [row] = await db
    .update(users)
    .set({ role })
    .where(eq(users.email, email.trim().toLowerCase()))
    .returning();
  return row;
}

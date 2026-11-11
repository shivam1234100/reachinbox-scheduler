import { randomUUID } from 'node:crypto';
import { inArray } from 'drizzle-orm';
import { db } from '../src/db/client.js';
import { users, type User } from '../src/db/schema.js';

const created: string[] = [];

/** Inserts a user with a unique Google subject so test files can run in parallel. */
export async function createTestUser(
  overrides: Partial<typeof users.$inferInsert> = {},
): Promise<User> {
  const id = randomUUID();
  const [row] = await db
    .insert(users)
    .values({
      googleSub: `test-sub-${id}`,
      email: `user-${id}@example.test`,
      name: 'Test User',
      avatarUrl: 'https://example.test/avatar.png',
      ...overrides,
    })
    .returning();
  if (!row) throw new Error('insert returned no row');
  created.push(row.id);
  return row;
}

/** Deletes everything created through createTestUser (cascades to dependent rows). */
export async function cleanupTestUsers(): Promise<void> {
  if (created.length === 0) return;
  await db.delete(users).where(inArray(users.id, created.splice(0)));
}

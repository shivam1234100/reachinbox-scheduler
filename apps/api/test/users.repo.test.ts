import { randomUUID } from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';
import { db } from '../src/db/client.js';
import { users } from '../src/db/schema.js';
import { findUserById, toMe, upsertGoogleUser } from '../src/modules/auth/users.repo.js';
import { eq } from 'drizzle-orm';

const subs: string[] = [];
const newSub = () => {
  const sub = `test-sub-${randomUUID()}`;
  subs.push(sub);
  return sub;
};

afterAll(async () => {
  for (const sub of subs) await db.delete(users).where(eq(users.googleSub, sub));
});

describe('upsertGoogleUser', () => {
  it('creates the user on first login', async () => {
    const sub = newSub();
    const user = await upsertGoogleUser({
      sub,
      email: 'first@example.test',
      name: 'First Login',
      picture: 'https://example.test/a.png',
    });
    expect(user).toMatchObject({
      googleSub: sub,
      email: 'first@example.test',
      name: 'First Login',
      avatarUrl: 'https://example.test/a.png',
    });
    expect(user.lastLoginAt).toBeInstanceOf(Date);
    expect(user.id).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('updates the same row on a later login instead of inserting another', async () => {
    const sub = newSub();
    const first = await upsertGoogleUser({
      sub,
      email: 'old@example.test',
      name: 'Old',
      picture: null,
    });
    const second = await upsertGoogleUser({
      sub,
      email: 'new@example.test',
      name: 'New Name',
      picture: 'https://example.test/new.png',
    });

    expect(second.id).toBe(first.id);
    expect(second).toMatchObject({
      email: 'new@example.test',
      name: 'New Name',
      avatarUrl: 'https://example.test/new.png',
    });
    expect(second.lastLoginAt!.getTime()).toBeGreaterThanOrEqual(first.lastLoginAt!.getTime());
    expect(second.createdAt.getTime()).toBe(first.createdAt.getTime());
    expect(await db.select().from(users).where(eq(users.googleSub, sub))).toHaveLength(1);
  });

  it('gives different Google accounts different users, even with the same email', async () => {
    const a = await upsertGoogleUser({
      sub: newSub(),
      email: 'same@example.test',
      name: 'A',
      picture: null,
    });
    const b = await upsertGoogleUser({
      sub: newSub(),
      email: 'same@example.test',
      name: 'B',
      picture: null,
    });
    expect(a.id).not.toBe(b.id);
  });
});

describe('findUserById', () => {
  it('returns undefined for an unknown id', async () => {
    expect(await findUserById(randomUUID())).toBeUndefined();
  });
});

describe('toMe', () => {
  it('exposes only id, name, email and avatarUrl', async () => {
    const user = await upsertGoogleUser({
      sub: newSub(),
      email: 'me@example.test',
      name: 'Me',
      picture: null,
    });
    expect(toMe(user)).toEqual({
      id: user.id,
      name: 'Me',
      email: 'me@example.test',
      avatarUrl: null,
    });
  });
});

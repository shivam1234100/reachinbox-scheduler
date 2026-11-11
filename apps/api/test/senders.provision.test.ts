import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { db } from '../src/db/client.js';
import { senders } from '../src/db/schema.js';
import { decrypt } from '../src/lib/crypto.js';
import {
  freshEtherealAccount,
  provisionEtherealSenders,
  type EtherealAccount,
} from '../src/modules/senders/provision.js';
import { listActiveSenders } from '../src/modules/senders/repo.js';
import { resetDatabase } from './helpers.js';

/**
 * A local stand-in for Ethereal's account API, so these tests need no network. It only covers
 * provisioning (a mailbox is handed out); no test pretends to send through it.
 */
const fakeAccount = (): EtherealAccount => ({
  user: `box-${randomUUID().slice(0, 8)}@ethereal.email`,
  pass: `pw-${randomUUID()}`,
  smtp: { host: 'smtp.ethereal.email', port: 587, secure: false },
  web: 'https://ethereal.email',
});

beforeEach(resetDatabase);
afterAll(resetDatabase);

describe('freshEtherealAccount', () => {
  it("turns off nodemailer's in-memory account cache before every call", async () => {
    // nodemailer returns the SAME account on every call while this is on, which is what made
    // the first run of senders:create fail on a duplicate address.
    const seen: Array<string | undefined> = [];
    const create = async () => {
      seen.push(process.env.ETHEREAL_CACHE);
      return fakeAccount();
    };
    delete process.env.ETHEREAL_CACHE;

    await freshEtherealAccount(create);
    await freshEtherealAccount(create);

    expect(seen).toEqual(['false', 'false']);
  });
});

describe('provisionEtherealSenders', () => {
  it('creates the requested number of senders with encrypted passwords', async () => {
    const accounts: EtherealAccount[] = [];
    const result = await provisionEtherealSenders(3, {
      createTestAccount: async () => {
        const account = fakeAccount();
        accounts.push(account);
        return account;
      },
    });

    expect(result.map((r) => r.label)).toEqual(['Ethereal 1', 'Ethereal 2', 'Ethereal 3']);
    const rows = await db.select().from(senders);
    expect(rows).toHaveLength(3);

    for (const [i, account] of accounts.entries()) {
      const row = rows.find((r) => r.email === account.user)!;
      expect(row).toMatchObject({
        smtpHost: 'smtp.ethereal.email',
        smtpPort: 587,
        smtpSecure: false,
        smtpUser: account.user,
        isActive: true,
      });
      expect(row.smtpPassEnc).not.toContain(account.pass); // never stored in the clear
      expect(row.smtpPassEnc.startsWith('v1:')).toBe(true);
      expect(decrypt(row.smtpPassEnc)).toBe(account.pass);
      expect(result[i]!.password).toBe(account.pass); // shown once so you can log in to Ethereal
    }
  });

  it('keeps numbering on from the senders that already exist', async () => {
    await provisionEtherealSenders(2, { createTestAccount: async () => fakeAccount() });
    const more = await provisionEtherealSenders(2, {
      createTestAccount: async () => fakeAccount(),
    });
    expect(more.map((m) => m.label)).toEqual(['Ethereal 3', 'Ethereal 4']);
    expect(await listActiveSenders()).toHaveLength(4);
  });

  it('refuses a duplicate address instead of overwriting', async () => {
    const account = fakeAccount();
    await provisionEtherealSenders(1, { createTestAccount: async () => account });
    await expect(
      provisionEtherealSenders(1, { createTestAccount: async () => account }),
    ).rejects.toThrow();
    expect(await db.select().from(senders).where(eq(senders.email, account.user))).toHaveLength(1);
  });

  it('lists senders in creation order so rotate is stable', async () => {
    const result = await provisionEtherealSenders(3, {
      createTestAccount: async () => fakeAccount(),
    });
    expect((await listActiveSenders()).map((s) => s.id)).toEqual(result.map((r) => r.id));
  });
});

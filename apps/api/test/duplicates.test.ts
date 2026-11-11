import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { db } from '../src/db/client.js';
import { sendLog } from '../src/db/schema.js';
import { findDuplicateSends } from '../src/modules/emails/duplicates.js';
import {
  closeTestQueues,
  createTestCampaign,
  createTestSender,
  createTestUser,
  insertEmails,
  resetDatabase,
} from './helpers.js';

beforeEach(resetDatabase);
afterAll(async () => {
  await resetDatabase();
  await closeTestQueues();
});

async function seedThree() {
  const user = await createTestUser();
  const sender = await createTestSender();
  const campaign = await createTestCampaign(user.id, sender.id);
  const rows = await insertEmails(campaign, 3, () => ({ status: 'sent' }));
  return { sender, rows };
}

describe('findDuplicateSends', () => {
  it('reports nothing when every email was sent once', async () => {
    const { sender, rows } = await seedThree();
    await db
      .insert(sendLog)
      .values(rows.map((r) => ({ emailId: r.id, senderId: sender.id, messageId: `<${r.id}@x>` })));
    expect(await findDuplicateSends()).toEqual([]);
  });

  it('reports nothing for an empty log', async () => {
    expect(await findDuplicateSends()).toEqual([]);
  });

  it('names every email that SMTP accepted more than once, worst first', async () => {
    const { sender, rows } = await seedThree();
    const log = (emailId: string, n: number) =>
      Array.from({ length: n }, () => ({
        emailId,
        senderId: sender.id,
        messageId: `<${emailId}@x>`,
      }));
    await db
      .insert(sendLog)
      .values([...log(rows[0]!.id, 2), ...log(rows[1]!.id, 3), ...log(rows[2]!.id, 1)]);

    expect(await findDuplicateSends()).toEqual([
      { emailId: rows[1]!.id, sends: 3 },
      { emailId: rows[0]!.id, sends: 2 },
    ]);
  });
});

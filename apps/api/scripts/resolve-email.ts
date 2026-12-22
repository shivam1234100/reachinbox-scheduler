import { parseArgs } from 'node:util';
import { pool } from '../src/db/client.js';
import { closeRedis, redis } from '../src/lib/redis.js';
import { resolveUncertain, type Resolution } from '../src/modules/emails/resolve.js';
import { closeQueues } from '../src/queues/emailQueue.js';

/**
 * `npm run emails:resolve -- --id <email-id> --as sent|failed|resend`
 *
 * Settles an email whose delivery outcome is unknown (status "uncertain"). Look at the
 * recipient's inbox or the SMTP server's logs first, then:
 *   --as sent     it arrived: record it as sent
 *   --as failed   it did not arrive, and should not be sent
 *   --as resend   it did not arrive: send it again now (same Message-ID)
 */
const { values } = parseArgs({ options: { id: { type: 'string' }, as: { type: 'string' } } });
const choices: Resolution[] = ['sent', 'failed', 'resend'];

if (!values.id || !choices.includes(values.as as Resolution)) {
  console.error('Usage: npm run emails:resolve -- --id <email-id> --as sent|failed|resend');
  process.exit(1);
}

try {
  const result = await resolveUncertain(values.id, values.as as Resolution);
  if (result.ok) {
    console.log(`Email ${values.id} is now ${result.status}.`);
  } else {
    console.error(
      result.reason === 'not-found'
        ? `No email with id ${values.id}.`
        : `Email ${values.id} is ${result.status ?? 'no longer'} uncertain, so nothing changed.`,
    );
    process.exitCode = 1;
  }
} finally {
  await closeQueues();
  await closeRedis(redis);
  await pool.end();
}

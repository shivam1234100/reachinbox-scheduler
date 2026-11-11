import { parseArgs } from 'node:util';
import { pool } from '../src/db/client.js';
import { describeError } from '../src/lib/errors.js';
import { provisionEtherealSenders } from '../src/modules/senders/provision.js';

/**
 * `npm run senders:create -- --count 3`
 * Creates Ethereal test accounts and stores them as senders. Run it again to add more, or if
 * an Ethereal account ever stops working.
 */
const MAX_COUNT = 20;

const { values } = parseArgs({ options: { count: { type: 'string', default: '3' } } });
const count = Number(values.count);

if (!Number.isInteger(count) || count < 1 || count > MAX_COUNT) {
  console.error(`--count must be a whole number from 1 to ${MAX_COUNT}`);
  process.exit(1);
}

try {
  console.log(`Creating ${count} Ethereal sender account(s)...\n`);
  const senders = await provisionEtherealSenders(count);
  for (const sender of senders) {
    console.log(`${sender.label}`);
    console.log(`  email:    ${sender.email}`);
    console.log(`  password: ${sender.password}`);
    console.log(`  login:    ${sender.loginUrl}\n`);
  }
  console.log('To watch emails arrive, log in at https://ethereal.email/login with one of these');
  console.log('accounts and open its Messages. The passwords are stored encrypted in Postgres.');
} catch (err) {
  console.error(`Could not create senders: ${describeError(err)}`);
  process.exitCode = 1;
} finally {
  await pool.end();
}

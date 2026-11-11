import { pool } from '../src/db/client.js';
import { findDuplicateSends } from '../src/modules/emails/duplicates.js';

/**
 * `npm run check:duplicates`
 * Prints every email that SMTP accepted more than once (more than one send_log row) and exits 1
 * if there are any. Prints "0 duplicates" otherwise.
 */
try {
  const duplicates = await findDuplicateSends();
  if (duplicates.length === 0) {
    console.log('0 duplicates');
  } else {
    console.log(`${duplicates.length} duplicate(s) found:`);
    for (const row of duplicates)
      console.log(`  email_id ${row.emailId} was sent ${row.sends} times`);
    process.exitCode = 1;
  }
} finally {
  await pool.end();
}

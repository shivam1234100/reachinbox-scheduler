import { parseArgs } from 'node:util';
import { USER_ROLES, type UserRole } from '@reachinbox/shared';
import { pool } from '../src/db/client.js';
import { setRoleByEmail } from '../src/modules/auth/users.repo.js';

/**
 * `npm run users:role -- --email someone@gmail.com --role admin|user`
 *
 * Changes a user's role. Admins can open the queue dashboard (Bull Board) and /metrics, and get
 * the operational Slack alerts. The change applies on the user's next request; no re-login needed.
 * Addresses in ADMIN_EMAILS become admin automatically when they log in.
 */
const { values } = parseArgs({ options: { email: { type: 'string' }, role: { type: 'string' } } });

if (!values.email || !USER_ROLES.includes(values.role as UserRole)) {
  console.error('Usage: npm run users:role -- --email someone@gmail.com --role admin|user');
  process.exit(1);
}

try {
  const user = await setRoleByEmail(values.email, values.role as UserRole);
  if (user) {
    console.log(`${user.email} is now ${user.role}.`);
  } else {
    console.error(`No user with email ${values.email}. They must log in with Google once first.`);
    process.exitCode = 1;
  }
} finally {
  await pool.end();
}

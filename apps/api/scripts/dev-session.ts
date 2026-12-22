import { eq } from 'drizzle-orm';
import { parseArgs } from 'node:util';
import { env } from '../src/config/env.js';
import { db, pool } from '../src/db/client.js';
import { users } from '../src/db/schema.js';
import { issueSession } from '../src/modules/auth/sessions.repo.js';

/**
 * `npm run dev:session -- --email you@gmail.com`
 *
 * Prints a session cookie for an existing user so you can call the API with curl:
 *   curl -H "Cookie: $(npm run -s dev:session -- --email you@gmail.com)" localhost:4000/api/senders
 *
 * Development only. It needs the same SESSION_SECRET as the API, so it grants nothing to
 * anyone who could not already read your .env. Each run creates a real, revocable session row,
 * so "log out everywhere" ends these too.
 */
const { values } = parseArgs({
  options: {
    email: { type: 'string' },
    create: { type: 'boolean', default: false },
  },
});

if (env.NODE_ENV === 'production') {
  console.error('dev:session refuses to run when NODE_ENV=production');
  process.exit(1);
}
if (!values.email) {
  console.error('Usage: npm run dev:session -- --email you@gmail.com [--create]');
  process.exit(1);
}

try {
  const email = values.email.trim().toLowerCase();
  let [user] = await db.select().from(users).where(eq(users.email, email)).limit(1);

  if (!user && values.create) {
    // A throwaway local user for API experiments. It cannot sign in through Google.
    [user] = await db
      .insert(users)
      .values({ googleSub: `dev-${email}`, email, name: email.split('@')[0] ?? email })
      .returning();
  }
  if (!user) {
    console.error(`No user with email ${email}. Log in once with Google first, or pass --create.`);
    process.exitCode = 1;
  } else {
    console.log(`ri_session=${await issueSession(user.id, 'dev-session script')}`);
  }
} finally {
  await pool.end();
}

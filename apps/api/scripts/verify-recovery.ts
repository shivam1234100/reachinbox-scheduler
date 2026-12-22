import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createWriteStream, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';

/**
 * `npm run verify:recovery`
 *
 * An end-to-end check of the claims the README makes, against the REAL stack: real worker
 * processes, real Redis and Postgres, and real SMTP delivery to the Ethereal senders in the
 * database. Nothing is mocked. It runs two phases, each with its own campaign:
 *
 *   concurrency  3 worker processes send one campaign together. Checks: every email sent exactly
 *                once, the sliding-window limits (per sender and per campaign), the minimum gap
 *                between one sender's sends, and per-sender send order.
 *   crash        2 workers; once a few emails are out, one is killed with SIGKILL (kill -9, no
 *                cleanup at all) and a fresh one starts. Checks: no email sent twice, every email
 *                ends sent (or, if the kill landed mid-SMTP, held as "uncertain", never resent),
 *                and the limits still hold.
 *
 * Isolation: a run uses its own queue prefix, Redis key prefix and search index, and its own
 * throwaway user. Everything it created is deleted at the end, by exact id or exact name.
 * Takes about 3 to 5 minutes. Needs `npm run infra:up` and at least 2 active senders.
 */

const { values } = parseArgs({
  options: {
    emails: { type: 'string', default: '12' },
    'keep-logs': { type: 'boolean', default: false },
  },
});

const RUN = randomUUID().slice(0, 8);
const WINDOW_S = 20;
const SENDER_LIMIT = 4;
const CAMPAIGN_LIMIT = 6;
const GAP_MS = 1000;
/** Clock and measurement slack: sends are timed at the claim, a few ms after the limiter ran. */
const TOLERANCE_MS = 300;

// Settings for this process AND the workers it starts. They must be in place before any
// application module is imported (env is parsed on import).
const overrides: Record<string, string> = {
  QUEUE_PREFIX: `bull-verify-${RUN}`,
  REDIS_KEY_PREFIX: `ri-verify-${RUN}`,
  ES_EMAILS_INDEX: `emails-verify-${RUN}`,
  RATE_LIMIT_WINDOW_SECONDS: String(WINDOW_S),
  MAX_EMAILS_PER_HOUR_PER_SENDER: String(SENDER_LIMIT),
  MIN_DELAY_BETWEEN_SENDS_MS: String(GAP_MS),
  WORKER_CONCURRENCY: '3',
  SMTP_SOCKET_TIMEOUT_MS: '10000',
  MAINTENANCE_INTERVAL_SECONDS: '15',
  LOG_LEVEL: 'info',
};
Object.assign(process.env, overrides);

const { eq, inArray, sql } = await import('drizzle-orm');
const { env } = await import('../src/config/env.js');
const { db, pool } = await import('../src/db/client.js');
const { emails, sendLog, users } = await import('../src/db/schema.js');
const { redis, closeRedis } = await import('../src/lib/redis.js');
const { es } = await import('../src/lib/elastic.js');
const { createCampaign } = await import('../src/modules/campaigns/service.js');
const { listActiveSenders } = await import('../src/modules/senders/repo.js');
const { getEmailQueue, closeQueues } = await import('../src/queues/emailQueue.js');
const { getNotificationQueue, closeNotificationQueue } =
  await import('../src/queues/notificationQueue.js');
const { getSearchQueue, closeSearchQueue } = await import('../src/queues/searchQueue.js');
const { getMaintenanceQueue, closeMaintenanceQueue } =
  await import('../src/queues/maintenanceQueue.js');

const logDir = mkdtempSync(join(tmpdir(), `reachinbox-verify-${RUN}-`));
const workers = new Set<ChildProcess>();
let workerCount = 0;

function startWorker(): ChildProcess {
  workerCount += 1;
  const log = createWriteStream(join(logDir, `worker-${workerCount}.log`));
  const child = spawn(process.execPath, ['--import', 'tsx', 'src/worker.ts'], {
    cwd: new URL('..', import.meta.url).pathname,
    env: { ...process.env, ...overrides },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout?.pipe(log);
  child.stderr?.pipe(log);
  workers.add(child);
  child.on('exit', () => workers.delete(child));
  return child;
}

async function stopWorker(child: ChildProcess, signal: NodeJS.Signals): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exited = new Promise<void>((resolve) => child.once('exit', () => resolve()));
  child.kill(signal);
  await Promise.race([exited, sleep(30_000)]);
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

interface Row {
  id: string;
  senderId: string;
  status: string;
  claimedAt: Date | null;
  originalScheduledAt: Date;
}

async function rowsOf(campaignId: string): Promise<Row[]> {
  return db
    .select({
      id: emails.id,
      senderId: emails.senderId,
      status: emails.status,
      claimedAt: emails.claimedAt,
      originalScheduledAt: emails.originalScheduledAt,
    })
    .from(emails)
    .where(eq(emails.campaignId, campaignId));
}

async function waitUntil(
  what: string,
  check: () => Promise<boolean>,
  timeoutMs: number,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await sleep(1000);
  }
}

const terminal = (status: string) => ['sent', 'failed', 'uncertain'].includes(status);

/** The most sends any window of `windowMs` holds. */
function maxInWindow(times: number[], windowMs: number): number {
  const sorted = [...times].sort((a, b) => a - b);
  let best = 0;
  for (let i = 0, j = 0; i < sorted.length; i += 1) {
    while (sorted[i]! - sorted[j]! >= windowMs) j += 1;
    best = Math.max(best, i - j + 1);
  }
  return best;
}

interface Check {
  name: string;
  ok: boolean;
  detail: string;
}

async function checkCampaign(campaignId: string, opts: { strictOrder: boolean }) {
  const rows = await rowsOf(campaignId);
  const results: Check[] = [];

  const [dup] = await db
    .select({
      emailsSentTwice: sql<number>`count(*) filter (where c > 1)::int`,
      logRows: sql<number>`coalesce(sum(c), 0)::int`,
    })
    .from(
      db
        .select({ c: sql<number>`count(*)`.as('c') })
        .from(sendLog)
        .where(
          inArray(
            sendLog.emailId,
            rows.map((r) => r.id),
          ),
        )
        .groupBy(sendLog.emailId)
        .as('per_email'),
    );
  results.push({
    name: 'no duplicates',
    ok: (dup?.emailsSentTwice ?? 0) === 0,
    detail: `${dup?.emailsSentTwice ?? 0} email(s) with more than one SMTP acceptance`,
  });

  const by = (status: string) => rows.filter((r) => r.status === status).length;
  results.push({
    name: 'every email accounted for',
    ok: by('sent') + by('uncertain') === rows.length && by('failed') === 0,
    detail: `${by('sent')} sent, ${by('uncertain')} uncertain (held, not resent), ${by('failed')} failed, of ${rows.length}`,
  });

  const sent = rows.filter((r) => r.status === 'sent' && r.claimedAt);
  const windowMs = WINDOW_S * 1000 - TOLERANCE_MS;
  const campaignMax = maxInWindow(
    sent.map((r) => r.claimedAt!.getTime()),
    windowMs,
  );
  results.push({
    name: 'campaign limit (rolling)',
    ok: campaignMax <= CAMPAIGN_LIMIT,
    detail: `max ${campaignMax} sends in any ${WINDOW_S} s, limit ${CAMPAIGN_LIMIT}`,
  });

  const senders = [...new Set(sent.map((r) => r.senderId))];
  let senderMax = 0;
  let minGap = Number.POSITIVE_INFINITY;
  let inversions = 0;
  for (const senderId of senders) {
    const mine = sent
      .filter((r) => r.senderId === senderId)
      .sort((a, b) => a.claimedAt!.getTime() - b.claimedAt!.getTime());
    senderMax = Math.max(
      senderMax,
      maxInWindow(
        mine.map((r) => r.claimedAt!.getTime()),
        windowMs,
      ),
    );
    for (let i = 1; i < mine.length; i += 1) {
      minGap = Math.min(minGap, mine[i]!.claimedAt!.getTime() - mine[i - 1]!.claimedAt!.getTime());
      if (mine[i]!.originalScheduledAt < mine[i - 1]!.originalScheduledAt) inversions += 1;
    }
  }
  results.push({
    name: 'sender limit (rolling)',
    ok: senderMax <= SENDER_LIMIT,
    detail: `max ${senderMax} sends per sender in any ${WINDOW_S} s, limit ${SENDER_LIMIT}`,
  });
  results.push({
    name: 'gap between sends',
    ok: minGap >= GAP_MS - TOLERANCE_MS,
    detail: `smallest gap between one sender's sends ${Number.isFinite(minGap) ? `${minGap} ms` : 'n/a'}, minimum ${GAP_MS} ms`,
  });
  results.push({
    name: opts.strictOrder ? 'send order per sender' : 'send order per sender (info)',
    ok: opts.strictOrder ? inversions === 0 : true,
    detail: opts.strictOrder
      ? `${inversions} email(s) went out before an earlier-planned one`
      : `${inversions} out of order. An email that was in the killed worker's hands is retried ` +
        'after BullMQ detects the stall, so it can follow later ones.',
  });
  return results;
}

let userId: string | undefined;
const campaignIds: string[] = [];

async function newCampaign(count: number, startInMs: number): Promise<string> {
  const result = await createCampaign(
    userId!,
    {
      subject: `verify-recovery ${RUN}`,
      body: '<p>Automated recovery verification. Safe to ignore.</p>',
      recipients: Array.from({ length: count }, (_, i) => `verify${i + 1}-${RUN}@example.test`),
      startAt: new Date(Date.now() + startInMs),
      delayBetweenSeconds: 0,
      hourlyLimit: CAMPAIGN_LIMIT,
      senderMode: 'rotate',
      senderId: null,
      duplicatesRemoved: 0,
    },
    null,
  );
  campaignIds.push(result.body.campaignId);
  return result.body.campaignId;
}

function print(phase: string, checks: Check[]): boolean {
  console.log(`\n${phase}`);
  for (const c of checks) console.log(`  ${c.ok ? 'PASS' : 'FAIL'}  ${c.name}: ${c.detail}`);
  return checks.every((c) => c.ok);
}

async function cleanUp(): Promise<void> {
  for (const child of [...workers]) await stopWorker(child, 'SIGTERM');
  // The user row cascades to its campaigns, emails, send_log rows and sessions.
  if (userId) await db.delete(users).where(eq(users.id, userId));
  for (const queue of [
    getEmailQueue(),
    getNotificationQueue(),
    getSearchQueue(),
    getMaintenanceQueue(),
  ]) {
    await queue.obliterate({ force: true }).catch(() => undefined);
  }
  let cursor = '0';
  do {
    const [next, keys] = await redis.scan(
      cursor,
      'MATCH',
      `${overrides.REDIS_KEY_PREFIX}:*`,
      'COUNT',
      500,
    );
    if (keys.length > 0) await redis.del(...keys);
    cursor = next;
  } while (cursor !== '0');
  await es.indices
    .delete({ index: overrides.ES_EMAILS_INDEX!, ignore_unavailable: true })
    .catch(() => undefined);
  await closeQueues();
  await closeNotificationQueue();
  await closeSearchQueue();
  await closeMaintenanceQueue();
  await closeRedis(redis);
  await pool.end();
}

let passed = false;
try {
  const senders = await listActiveSenders();
  if (senders.length < 2) {
    throw new Error('Needs at least 2 active senders. Run: npm run senders:create -- --count 2');
  }
  const count = Math.max(8, Number(values.emails));
  const [user] = await db
    .insert(users)
    .values({
      googleSub: `verify-${RUN}`,
      email: `verify-${RUN}@example.test`,
      name: 'verify-recovery',
    })
    .returning();
  userId = user!.id;
  console.log(
    `verify-recovery ${RUN}: ${count} emails per phase, ${senders.length} senders, ` +
      `limits ${SENDER_LIMIT}/sender and ${CAMPAIGN_LIMIT}/campaign per rolling ${WINDOW_S} s, ` +
      `gap ${GAP_MS} ms. Worker logs: ${logDir}`,
  );
  void env;

  // ---- phase 1: three workers at once -----------------------------------------------------
  const first = await newCampaign(count, 2000);
  const phaseOneWorkers = [startWorker(), startWorker(), startWorker()];
  await waitUntil(
    'phase 1 to finish',
    async () => (await rowsOf(first)).every((r) => terminal(r.status)),
    6 * 60_000,
  );
  for (const child of phaseOneWorkers) await stopWorker(child, 'SIGTERM');
  const phaseOne = print(
    'Phase 1: 3 workers sending one campaign',
    await checkCampaign(first, { strictOrder: true }),
  );

  // ---- phase 2: kill -9 a worker mid-campaign ----------------------------------------------
  const second = await newCampaign(count, 2000);
  const victim = startWorker();
  startWorker();
  await waitUntil(
    'the first sends of phase 2',
    async () => (await rowsOf(second)).filter((r) => r.status === 'sent').length >= 3,
    3 * 60_000,
  );
  await stopWorker(victim, 'SIGKILL');
  console.log('\nkilled one worker with SIGKILL; starting a replacement in 3 s');
  await sleep(3000);
  startWorker();
  await waitUntil(
    'phase 2 to finish',
    async () => (await rowsOf(second)).every((r) => terminal(r.status)),
    8 * 60_000,
  );
  const phaseTwo = print(
    'Phase 2: kill -9 one of 2 workers mid-campaign, then start a new one',
    await checkCampaign(second, { strictOrder: false }),
  );

  passed = phaseOne && phaseTwo;
  console.log(`\n${passed ? 'ALL CHECKS PASSED' : 'SOME CHECKS FAILED'}`);
} catch (err) {
  console.error(`\nverify-recovery could not finish: ${(err as Error).message}`);
} finally {
  await cleanUp();
  if (!passed || values['keep-logs']) console.log(`Worker logs kept in ${logDir}`);
  process.exitCode = passed ? 0 : 1;
}

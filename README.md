# ReachInbox Email Job Scheduler

> Demo Video Link: https://drive.google.com/file/d/1bNSq5N8LiiLKb6nWKMQUDvhhQrIq0PXh/view?usp=sharing

A full-stack email job scheduler. An Express API accepts scheduling requests and stores them in
Postgres. BullMQ delayed jobs in Redis fire each email at its scheduled time (no cron anywhere),
and workers send through Ethereal SMTP from several senders. A per-sender minimum gap and an
hourly limit are enforced atomically in Redis, so they hold across any number of worker processes;
when a limit is reached, emails are moved to the next window and never dropped. Slack is told the
moment a limit is hit (real OAuth, no mock), Elasticsearch makes emails searchable, and a React
dashboard (matching the Figma) shows the Scheduled and Sent lists with live updates. State survives
restarts: Redis keeps the queues on disk, Postgres is the source of truth, and the worker
reconciles on boot.

## Quick start

### Prerequisites

- Node.js 24 LTS (22 and 26 also work) and npm
- Docker Desktop, running, with at least 4 GB of RAM (Elasticsearch alone needs about 1 GB)
- Free ports: 5173 (web), 4000 (API), 5432 (Postgres), 6379 (Redis), 9200 (Elasticsearch)
- A Google OAuth client (the login is real; see [Google OAuth setup](#google-oauth-setup))

### Run it

```bash
cp .env.example .env
# Generate two different secrets and paste them into .env as SESSION_SECRET and ENCRYPTION_KEY:
openssl rand -base64 32
openssl rand -base64 32
# Add GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET to .env (see "Google OAuth setup" below)
npm install
npm run infra:up
npm run db:migrate
npm run senders:create -- --count 3
npm run dev
```

The API and worker refuse to start until `.env` is complete, and the error names the missing
variable (never its value). Sign in at http://localhost:5173 with Google.

| What          | URL                                                                  |
| ------------- | -------------------------------------------------------------------- |
| Web dashboard | http://localhost:5173                                                |
| API health    | http://localhost:4000/health                                         |
| Bull Board    | http://localhost:4000/admin/queues (or the **Queue dashboard** link) |

`npm run dev` starts four processes with coloured prefixes: the shared-package type watcher, the
API, the worker and the web app. `npm test` needs the infrastructure running; it uses its own
database (`reachinbox_test`, created by `infra/initdb`), its own Redis prefixes and its own
Elasticsearch index, so it never touches your development data.

To try the upload on the compose page, use the files in `samples/`: `leads-20.csv` (20
addresses), `leads-1000.csv` (1,000) and `leads-messy.txt` (7 good addresses, 2 repeats and 2
invalid ones, in mixed formats).

## Running the pieces separately

Infrastructure only: `npm run infra:up` (stop with `npm run infra:down`; data stays in named
volumes).

| Process  | Command              | Notes                                                                                                                                                   |
| -------- | -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| API      | `npm run dev:api`    | Express, HTTP only. It never sends email.                                                                                                               |
| Worker   | `npm run dev:worker` | The BullMQ workers: email sending, Slack alerts and search indexing. Start it twice in two terminals to see that several workers stay correct together. |
| Frontend | `npm run dev:web`    | Vite dev server on 5173. It proxies `/api` and `/admin` to the API.                                                                                     |

The database and Redis come from `npm run infra:up`. Production build: `npm run build`, then
`npm run start:api` and `npm run start:worker` (and serve `apps/web/dist` with any static server
that forwards `/api` to the API).

Other scripts: `npm run load:test -- --count 1000` (see [Load test](#load-test)),
`npm run check:duplicates`, `npm run es:reindex`, `npm run lint`, `npm run format:check`,
`npm run typecheck`.

## Ethereal setup and environment variables

### Ethereal senders

[Ethereal](https://ethereal.email) is a fake SMTP service: it accepts mail and shows it in a web
inbox but never delivers it. There is no signup. Once Docker is up and migrations have run:

```bash
npm run senders:create -- --count 3
```

This asks Ethereal for three throwaway mailboxes and stores them as senders, with the SMTP
password encrypted (AES-256-GCM, key `ENCRYPTION_KEY`). It prints each mailbox's address and
password. To watch mail arrive, log in at https://ethereal.email/login with one of them and open
its **Messages**. Each sent email also gets a preview URL, shown on the email's detail page and as
a link on every row in the Sent tab. Run the command again to add more senders, or if an Ethereal
account ever stops working. A campaign sends from one chosen sender or **rotates** across all
active senders.

### Calling the API with curl

Every `/api` route except login needs the session cookie. After you have logged in once with
Google, this prints a cookie for your user (it refuses to run when `NODE_ENV=production`):

```bash
COOKIE=$(npm run -s dev:session -- --email you@gmail.com)
curl -H "Cookie: $COOKIE" localhost:4000/api/senders
```

Schedule a campaign. The `Idempotency-Key` makes retries and double clicks safe: posting the same
key again returns the same campaign with `200` instead of creating a second one.

```bash
curl -X POST localhost:4000/api/campaigns \
  -H "Cookie: $COOKIE" -H 'Content-Type: application/json' \
  -H "Idempotency-Key: $(uuidgen)" \
  -d '{
    "subject": "Quick question about Q1 hiring",
    "body": "Hi there,\n\nI noticed...",
    "senderMode": "rotate",
    "recipients": ["a@example.com", "b@example.com"],
    "startAt": "2026-11-12T04:30:00.000Z",
    "delayBetweenSeconds": 2,
    "hourlyLimit": 200
  }'
```

`startAt` is an ISO date with an offset (a time in the past means "now"). Recipients are trimmed,
lowercased and deduplicated, and the response reports `duplicatesRemoved`.

### Environment variables

`.env.example` is the source of truth for names and example values. Every variable is validated
with zod when the API or worker starts. A missing or invalid one stops the process with a message
naming it. A blank value counts as unset. The table lists the default that applies when the
variable is absent; "required" means there is none.

| Variable                           | Default                                             | What it does                                                                                |
| ---------------------------------- | --------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| **App**                            |                                                     |                                                                                             |
| `NODE_ENV`                         | `development`                                       | `development`, `test` or `production` (production sets the `Secure` cookie flag)            |
| `API_PORT`                         | `4000`                                              | Port of the API                                                                             |
| `FRONTEND_URL`                     | `http://localhost:5173`                             | The web app's origin (CORS, and where login redirects to)                                   |
| `SESSION_SECRET`                   | required                                            | Signs the session JWT and OAuth cookies (at least 32 characters; `openssl rand -base64 32`) |
| `ENCRYPTION_KEY`                   | required                                            | AES-256-GCM key for SMTP passwords and Slack tokens at rest (`openssl rand -base64 32`)     |
| `LOG_LEVEL`                        | `info` (`silent` in tests)                          | pino level: `fatal` … `trace`, or `silent`                                                  |
| `REQUEST_BODY_LIMIT`               | `5mb`                                               | Largest JSON body the API accepts                                                           |
| `REDIS_KEY_PREFIX`                 | `ri`                                                | Prefix of every application key in Redis (counters, sent markers, locks)                    |
| `QUEUE_PREFIX`                     | `bull`                                              | BullMQ key prefix (tests use another one)                                                   |
| `SHUTDOWN_TIMEOUT_MS`              | `30000`                                             | How long a graceful shutdown may take before the process is forced to exit                  |
| `HEALTH_CHECK_TIMEOUT_MS`          | `2000`                                              | Timeout of each dependency check in `/health`                                               |
| **Infrastructure**                 |                                                     |                                                                                             |
| `DATABASE_URL`                     | required (`.env.example`: local Postgres)           | Postgres connection string                                                                  |
| `TEST_DATABASE_URL`                | optional (`.env.example`: `reachinbox_test`)        | Database the tests run against (its name must end in `_test`)                               |
| `REDIS_URL`                        | required (`.env.example`: `redis://localhost:6379`) | Redis connection string                                                                     |
| `ELASTICSEARCH_URL`                | required (`.env.example`: `http://localhost:9200`)  | Elasticsearch address                                                                       |
| `ES_EMAILS_INDEX`                  | `emails`                                            | Name of the search index                                                                    |
| `ES_REQUEST_TIMEOUT_MS`            | `10000`                                             | How long one Elasticsearch request may take                                                 |
| **Google OAuth**                   |                                                     |                                                                                             |
| `GOOGLE_CLIENT_ID`                 | required                                            | Google OAuth client id                                                                      |
| `GOOGLE_CLIENT_SECRET`             | required                                            | Google OAuth client secret                                                                  |
| `GOOGLE_REDIRECT_URI`              | `http://localhost:4000/api/auth/google/callback`    | Must match the redirect URI registered with Google exactly                                  |
| **Slack OAuth** (all optional)     |                                                     |                                                                                             |
| `SLACK_CLIENT_ID`                  | none                                                | Slack app client id. Without all three Slack values the sidebar says "Slack not configured" |
| `SLACK_CLIENT_SECRET`              | none                                                | Slack app client secret                                                                     |
| `SLACK_REDIRECT_URI`               | none                                                | `https://<your-ngrok-domain>/api/integrations/slack/callback`                               |
| `SLACK_SCOPES`                     | `incoming-webhook`                                  | OAuth scope requested                                                                       |
| **Scheduler and throughput**       |                                                     |                                                                                             |
| `WORKER_CONCURRENCY`               | `5`                                                 | Email jobs one worker process runs in parallel                                              |
| `MIN_DELAY_BETWEEN_SENDS_MS`       | `2000`                                              | Minimum gap between two sends from the same sender                                          |
| `MAX_EMAILS_PER_HOUR_PER_SENDER`   | `200`                                               | Per-sender cap per window; also the ceiling of the compose form's hourly limit              |
| `RATE_LIMIT_WINDOW_SECONDS`        | `3600`                                              | Window length. Use `60` for a demo so the rollover is visible                               |
| `RATE_LIMIT_MAX_LOOKAHEAD_WINDOWS` | `720`                                               | How many windows ahead a seat may be reserved (720 hours = 30 days)                         |
| `EMAIL_JOB_ATTEMPTS`               | `3`                                                 | SMTP attempts per email (exponential backoff)                                               |
| `EMAIL_JOB_BACKOFF_MS`             | `5000`                                              | First retry delay; it doubles each time                                                     |
| `MAX_RECIPIENTS_PER_CAMPAIGN`      | `10000`                                             | Recipient cap per campaign                                                                  |
| `NOTIFICATION_JOB_ATTEMPTS`        | `5`                                                 | Attempts to deliver one Slack alert                                                         |
| `NOTIFICATION_JOB_BACKOFF_MS`      | `5000`                                              | First retry delay of a Slack alert                                                          |
| **Search and lists**               |                                                     |                                                                                             |
| `SEARCH_JOB_ATTEMPTS`              | `50`                                                | Attempts per index job (so a long Elasticsearch outage still catches up)                    |
| `SEARCH_JOB_BACKOFF_MS`            | `2000`                                              | First retry delay of an index job; it doubles up to the cap below                           |
| `SEARCH_JOB_BACKOFF_MAX_MS`        | `60000`                                             | Longest wait between two index retries                                                      |
| `SEARCH_WORKER_CONCURRENCY`        | `2`                                                 | Index jobs processed at once                                                                |
| `SEARCH_DEFAULT_PAGE_SIZE`         | `20`                                                | Search results per page when `size` is omitted                                              |
| `SEARCH_MAX_PAGE_SIZE`             | `100`                                               | Largest search page                                                                         |
| `SEARCH_MAX_QUERY_LENGTH`          | `200`                                               | Longest search text                                                                         |
| `SEARCH_MAX_RESULTS`               | `10000`                                             | `page × size` limit (Elasticsearch's own result window)                                     |
| `LIST_DEFAULT_PAGE_SIZE`           | `25`                                                | Rows per page in the Scheduled and Sent lists                                               |
| `LIST_MAX_PAGE_SIZE`               | `100`                                               | Largest list page                                                                           |
| **Bull Board**                     |                                                     |                                                                                             |
| `BULL_BOARD_PATH`                  | `/admin/queues`                                     | Where the queue dashboard is served                                                         |

## Google OAuth and Slack app setup

### Google OAuth setup

Login is a real server-side Google OAuth code flow (PKCE, state check, ID token verified against
your client ID). Only the non-sensitive scopes `openid email profile` are requested, so Google
needs no app verification.

1. In [console.cloud.google.com](https://console.cloud.google.com) create a project, then open
   **Google Auth Platform**.
2. **Branding**: set an app name and support email. **Audience**: choose _External_ and leave it
   in _Testing_. Add your own Gmail address under **Test users**. In Testing mode only listed test
   users can sign in.
3. **Clients** → **Create client** → **Web application**:
   - Authorized JavaScript origin: `http://localhost:5173`
   - Authorized redirect URI: `http://localhost:4000/api/auth/google/callback` (it must match
     exactly: `http`, no trailing slash)
4. Copy the **Client secret** straight away, because Google only shows it once. Put both values in
   `.env` as `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`.

The session is an HS256 JWT in an httpOnly `ri_session` cookie (7 days, `SameSite=Lax`, `Secure`
in production). Cookies are scoped by host and not by port, so the cookie set by `localhost:4000`
is also sent through the Vite proxy on `localhost:5173`. The SPA only calls relative `/api` URLs.

### Slack app setup (and ngrok)

Slack alerts use a real OAuth v2 flow with the `incoming-webhook` scope: the user clicks **Connect
Slack**, picks a channel on Slack's consent screen, and the app stores the webhook (encrypted) and
posts a "connected" message to that channel. Slack only accepts an **HTTPS** redirect URL, so
`localhost` does not work and you need a tunnel.

1. **ngrok.** Create a free account at ngrok.com, install the CLI, and run
   `ngrok config add-authtoken <your-token>` once. In the ngrok dashboard open **Domains** and copy
   your free dev domain (for example `abc123.ngrok-free.dev`). It stays the same across restarts.
2. **Slack workspace.** Use a workspace where you can install apps (a free one you create is
   fine) and create a channel such as `#email-alerts`.
3. **Slack app.** At [api.slack.com/apps](https://api.slack.com/apps) choose **Create New App** →
   **From scratch**, name it "ReachInbox Scheduler" and pick your workspace. Then:
   - **OAuth & Permissions** → **Redirect URLs** → add
     `https://<your-ngrok-domain>/api/integrations/slack/callback` and **Save URLs**.
   - **OAuth & Permissions** → **Scopes** → **Bot Token Scopes** → add `incoming-webhook`.
   - **Incoming Webhooks** → make sure **Activate Incoming Webhooks** is on.
   - **Basic Information** → **App Credentials** → copy the **Client ID** and **Client Secret**.
     The signing secret is not needed, because the app receives no Slack events.
4. **`.env`.** Set `SLACK_CLIENT_ID`, `SLACK_CLIENT_SECRET` and
   `SLACK_REDIRECT_URI=https://<your-ngrok-domain>/api/integrations/slack/callback`.
   Until all three are set the sidebar shows "Slack not configured" and nothing crashes.
5. **Run the tunnel** in its own terminal while you test Slack: `ngrok http 4000`.

Do not use **Install to Workspace** in the Slack dashboard: the install has to go through the
**Connect Slack** button, because that is the OAuth flow the app implements. On the free plan ngrok
shows a one-time "You are about to visit…" page in the browser. Click **Visit Site**.

The sidebar then shows a **Connect Slack** button. Once connected it shows the channel, with a menu
to **Send test message** and **Disconnect**. Disconnecting revokes the token with Slack (best
effort) and deletes the stored connection. Connecting again works straight away: the worker reads
the connection from the database every time it sends an alert, so nothing needs a restart.

**What triggers an alert.** The moment an hourly window fills, or the first email is refused in it,
whichever comes first. A Redis `SET NX` (per user, per limit and per window) lets exactly one worker
queue the alert, so a window produces one message however many emails run into the limit. When the
limit that binds is the **campaign's**, every sender hits it together, so the alert is per campaign
and window rather than per sender. If Slack is not connected the alert is skipped quietly. If Slack
answers 404 `no_service` or `channel_not_found` (or 403 or 410 `channel_is_archived`) the
connection is marked revoked and not retried; any other failure is retried with backoff.

## Architecture overview

```mermaid
flowchart LR
  Browser["Browser<br/>React + Vite + Tailwind"] -- "/api (Vite proxy)" --> API["API process<br/>Express 5"]
  API -- "campaigns, emails, state" --> PG[("Postgres 17<br/>source of truth")]
  API -- "delayed jobs, OAuth state" --> Redis[("Redis 7.4<br/>AOF on disk")]
  Worker["Worker process<br/>BullMQ workers"] -- "consume jobs<br/>counters, gap slots" --> Redis
  Worker -- "claim, finalize, send_log" --> PG
  Worker -- "SMTP" --> Ethereal["Ethereal"]
  Worker -- "webhook" --> Slack["Slack"]
  Worker -- "bulk upsert" --> ES[("Elasticsearch 9<br/>rebuildable index")]
  API -- "search" --> ES
  API -. "OAuth" .-> Google["Google"]
  Slack -. "OAuth callback via ngrok" .-> API
```

**Processes.** The _API_ (`apps/api/src/server.ts`) serves HTTP and Bull Board and never sends
email. The _worker_ (`apps/api/src/worker.ts`) runs the BullMQ workers and the boot
reconciliation; start as many as you like. The _web_ app is a static SPA behind a dev proxy: both
OAuth flows need server callbacks, so keeping auth entirely in Express avoids server-side
rendering cookie edge cases.

**Queues** (BullMQ 5 on Redis):

| Queue           | Jobs                                             | Notes                                                                          |
| --------------- | ------------------------------------------------ | ------------------------------------------------------------------------------ |
| `email-send`    | One **delayed** job per email, id `email-<uuid>` | The scheduler. Retries with exponential backoff                                |
| `notifications` | Slack alerts when a rate limit is hit            | Deduplicated per window                                                        |
| `search-index`  | `upsert { emailIds[] }`                          | Re-reads Postgres, so jobs can run in any order; retries with a capped backoff |

**Data.** Postgres holds `users`, `senders`, `campaigns`, `emails`, `send_log` (append-only proof
of every SMTP acceptance), `slack_connections` and `notification_log`. The body lives on the
campaign only. Redis holds the queues and all counters. Elasticsearch holds a rebuildable copy.

**Email lifecycle.**

```mermaid
stateDiagram-v2
  [*] --> scheduled: POST /api/campaigns
  scheduled --> deferred: hourly window full, moved to a later window
  deferred --> deferred: still full, moved again
  scheduled --> sending: a worker claims the row
  deferred --> sending: a worker claims the row
  sending --> sent: SMTP accepted
  sending --> scheduled: attempt failed, retry after backoff
  sending --> failed: permanent error, or attempts used up
  sent --> [*]
  failed --> [*]
```

The Scheduled tab shows `scheduled`, `deferred` and `sending`. The Sent tab shows `sent` and
`failed`. A deferred email keeps `original_scheduled_at`, so the move stays visible in the UI.

### How scheduling works

`POST /api/campaigns` (zod-validated, with an `Idempotency-Key` header):

1. **Validate** with the shared schema: subject 1 to 255 characters, body 1 to 50,000, recipients
   trimmed, lowercased, deduplicated and checked (up to `MAX_RECIPIENTS_PER_CAMPAIGN`),
   `hourlyLimit` between 1 and `MAX_EMAILS_PER_HOUR_PER_SENDER`.
2. **Idempotency.** If `(user, key)` already exists, return that campaign with `200` and create
   nothing. A race between two identical requests is settled by a unique constraint.
3. **Plan times.** `gap = max(delayBetweenSeconds × 1000, MIN_DELAY_BETWEEN_SENDS_MS)` and
   `scheduledAt[i] = startAt + i × gap`. A `startAt` in the past means now. The hourly limit is
   _not_ pre-planned: senders are shared across campaigns, so it is enforced when the email is
   sent.
4. **Assign senders.** `single` uses one sender; `rotate` gives email `i` to `activeSenders[i % n]`.
5. **Persist in one transaction**: the campaign, then the emails in multi-row chunks of 1,000.
6. **Enqueue after commit** with `addBulk` in chunks of 500, one delayed job per email
   (`delay = scheduledAt − now`). If the process dies between commit and enqueue, boot
   reconciliation adds the missing jobs; job ids are deterministic, so adding twice is harmless.
7. **Index**: `search-index` jobs for the new emails. This never fails the request.

At the due time BullMQ hands the job to a worker. There is no cron and no polling loop that looks
for due emails: the only timing mechanism is BullMQ's delayed jobs (plus `moveToDelayed` for
deferrals).

### How persistence on restart is handled

- **Redis** runs with `appendonly yes` and `appendfsync everysec` on a named volume, so the
  delayed jobs survive a Redis restart (at most about a second of writes can be lost).
- **Postgres** runs on a named volume and is the source of truth for every email's state.
- **Boot reconciliation** runs once when a worker starts (not on a timer). Behind a Redis lock,
  it pages through `scheduled` and `deferred` emails in batches of 1,000 and re-adds any whose job
  is missing, with the same job id. It also re-queues emails stuck in `sending` for more than two
  minutes. It logs `{ checked, reEnqueued, recovered }`.
- **Overdue jobs.** When a stopped worker comes back, BullMQ promotes every delayed job whose time
  has passed. Overdue emails go out straight away, in order, and still pass through the rate
  limiter and the gap slot. Future emails fire on time.
- **Graceful shutdown.** On `SIGINT` or `SIGTERM` the worker stops taking jobs, waits for the ones
  running, then closes the queues, the database pool and Redis. It is forced after
  `SHUTDOWN_TIMEOUT_MS`.
- **Crash (`kill -9`).** The job's lock expires (60 s), BullMQ's stalled-job check re-queues it
  (every 30 s), and the processor resolves it: if Redis holds a `sent:{id}` marker, the email is
  recorded as sent without sending again; otherwise it is sent once.

**Five layers keep an email from being sent twice:**

| #   | Layer                                                       | Prevents                                               |
| --- | ----------------------------------------------------------- | ------------------------------------------------------ |
| 1   | `Idempotency-Key` with unique `(user_id, idempotency_key)`  | The same compose submission creating a second campaign |
| 2   | Unique `(campaign_id, recipient)`                           | The same address twice in one campaign                 |
| 3   | Deterministic job id `email-<uuid>`                         | Two queue jobs for one email (reconciliation, retries) |
| 4   | Conditional database claim (`UPDATE … WHERE status IN (…)`) | Two workers sending the same email                     |
| 5   | Redis `sent:{id}` marker, written right after SMTP accepts  | Resending after a crash between SMTP and the database  |

`npm run check:duplicates` proves it: `send_log` gets one row per SMTP acceptance, written in the
same transaction that marks the email sent, and the command lists any email with more than one
row (or prints `0 duplicates`, and exits 1 when it finds any).

### How rate limiting and concurrency are implemented

**Minimum 2 seconds between sends per sender (configurable)** with `MIN_DELAY_BETWEEN_SENDS_MS`.

**Concurrency.** Each worker runs `WORKER_CONCURRENCY` email jobs at once (default 5), and you can
run several workers. This is safe because there is no module-level state that matters for
correctness: every state change is a conditional `UPDATE … WHERE status IN (…)`, and every counter
and slot is an atomic Lua script in Redis (no read-modify-write from Node).

**The per-sender gap (Lua).** Each job reserves "the next free send slot" for its sender with
`slot = max(now, last + gap)` and then waits for it. Concurrent jobs get distinct, increasing
slots, so there is no thundering herd; different senders run in parallel, so concurrency still
means something. The gap is enforced between send _starts_.

**The hourly limit (Lua seat reservation).** Each sender and each campaign has a counter per
window (`w = floor(epochMs / windowMs)`). One atomic script finds the first window, starting from
now, in which both counters are under their limits, increments them and returns
`[window, seat, filled]`. The effective limit is the smaller of the sender limit (from env) and
the campaign limit (from the compose form). If the current window is full, the email is **moved,
not dropped or failed**: its row becomes `deferred` with the new time, and the job is moved to
`windowStart + seat × gap` with `job.moveToDelayed` (a `DelayedError`, which does not count as an
attempt). The seat index keeps the original order inside the new window. The reserved window is
stored in the job data, so a job that wakes in its window (or retries after an SMTP error) does not
take a second seat.

**Why not only BullMQ's limiter?** `limiter: { max: 1, duration: 2000 }` is simple, but it is
global per queue: it would serialise all senders and make concurrency pointless. It also has no
per-sender or per-campaign dimension, and it cannot move an email into a specific future window or
tell you the new time. Redis counters keyed by window and sender give all of that, and stay correct
across any number of workers.

#### Worked example: 1,000 emails at once

Setup: 1,000 emails, one sender, start at 10:00:00, 2 s delay, `MAX_EMAILS_PER_HOUR_PER_SENDER=200`,
campaign hourly limit 200, concurrency 5, one-hour windows.

- **Insert and enqueue:** 1,000 rows in one transaction, then 2 `addBulk` calls of 500. Measured:
  `load:test --count 1000` inserted and queued all 1,000 emails (3 senders in rotation, split
  334 / 333 / 333) in about 250 ms.
- **Planned times** run from 10:00:00 to about 10:33:18.
- **Emails 1 to 200** send about one every 2 s, from 10:00:00 to about 10:06:38. Email 200 takes
  the last seat, which sets the "filled" flag, and Slack gets the alert at that moment.
- **Emails 201 to 1000** come due one by one. Each finds the current window full and reserves the
  next free seat: 201 to 400 go to the 11:00 window (run at 11:00:00 + seat × 2 s), 401 to 600 to
  12:00, 601 to 800 to 13:00, and 801 to 1000 to 14:00. Each row's status becomes `deferred` and its
  `scheduled_at` is updated, so the UI shows the new time.
- **Nothing is dropped or failed**, and the order is preserved. The last email goes out at about
  14:06:38. One Slack alert fires per filled window (5 in total), never one per job.
- With three senders in `rotate` mode the per-sender limits apply independently, so the campaign
  limit becomes the binding constraint.

Windows are fixed epoch windows, which means UTC clock hours. In IST (UTC+5:30) an hour window runs
from hh:30 to hh+1:30.

#### Load test

```bash
npm run load:test -- --count 1000 --sender rotate --start-in 30s --user-email you@gmail.com
```

This generates fake recipients (`lead+1@example.com` and so on) and calls the same campaign
service the API uses, so it exercises the real insert, enqueue and rate-limit path. It prints the
schedule it created and what the limiter is expected to do. To see deferrals within minutes, start
the worker with a short window and a small limit:

```bash
RATE_LIMIT_WINDOW_SECONDS=60 MAX_EMAILS_PER_HOUR_PER_SENDER=5 MIN_DELAY_BETWEEN_SENDS_MS=1000 npm run dev:worker
```

Add `--create` to make a throwaway local user if you have not logged in yet. Emails really are
sent to your Ethereal senders.

### Search (Elasticsearch)

Postgres is the source of truth. Elasticsearch holds a searchable copy of every email (index
`emails`, one document per email, created by the API on boot if it is missing) and can always be
rebuilt from Postgres.

**How the copy stays current.** Every state change (scheduled, deferred, sending, a failed attempt,
sent) adds a job to the `search-index` queue with the email ids. The worker loads the current rows
from Postgres and bulk-writes them with the email id as the document `_id`, so a job can run twice
or out of order without harm. The row's `updated_at` is also the document's external version: if
two jobs overlap, the one that read older data is rejected by Elasticsearch instead of
overwriting newer data (this is the one field added to the spec's mapping: `updatedAt`).

**Elasticsearch down.** Telling the queue about a change is only a Redis write, so sending never
waits for Elasticsearch. Failed index jobs retry with exponential backoff (2 s, 4 s, 8 s … capped at
60 s, up to 50 attempts) and the backlog catches up after it returns. The search endpoint answers
`503 SEARCH_UNAVAILABLE` meanwhile. If a job ever runs out of attempts, or you restore an old
database, rebuild everything with `npm run es:reindex`. It deletes the index, creates it again with
the current mapping and bulk-loads every email from Postgres in batches of 1,000 (Postgres is never
changed).

**The search endpoint.** `GET /api/emails/search?q=<text>&tab=scheduled|sent&page=1&size=20`
(session cookie required, `q` is required). It only ever returns the signed-in user's emails of
that tab. Matching is search-as-you-type on the recipient and subject (subject counts double) plus
full text on the body, and every word must match, with the last one allowed to be half typed:
`alice.jo`, `acme` and `quick hir` all find what you expect. Results are best match first, then by
time. Each hit carries `highlights`, HTML-escaped with matches wrapped in `<mark>`. Elasticsearch
decides which emails match and in what order, and Postgres supplies each row, so a status that
changed a moment ago is already correct even if the index is a second behind. A new campaign is
searchable within about a second.

## Features implemented

The assignment's requirements, where each is implemented and how it is proven.

### Backend

| Requirement                                     | Implementation                                                                                                      | Proof                                                                  |
| ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| Accept scheduling requests via API              | `POST /api/campaigns`, zod-validated, `Idempotency-Key` header                                                      | `campaigns.api` tests                                                  |
| Store in a relational database                  | Postgres 17 with Drizzle ORM and migrations                                                                         | `db:migrate`, API tests on a real database                             |
| BullMQ delayed jobs, no cron                    | `email-send` queue, one delayed job per email, `jobId = email-<uuid>`; ESLint bans cron libraries and `setInterval` | `npm run lint`, restart check                                          |
| Multiple senders via Ethereal                   | `senders` table, `senders:create` script, `single` or `rotate` modes                                                | live sends to three Ethereal inboxes                                   |
| Searchable via Elasticsearch                    | `search-index` queue keeps the index in sync; `GET /api/emails/search`; `es:reindex`                                | `search.*` tests; Elasticsearch stopped live                           |
| Live BullMQ dashboard                           | Bull Board at `/admin/queues`, behind login                                                                         | `board` test                                                           |
| Survive restarts, correct timing                | Redis AOF, Postgres volume, boot reconciliation, graceful shutdown, crash recovery                                  | `reconcile` and worker tests; `kill -9` live                           |
| No duplicates, idempotency                      | The five layers above                                                                                               | `npm run check:duplicates` prints 0                                    |
| Configurable worker concurrency                 | `WORKER_CONCURRENCY`; parallel-safe by design                                                                       | worker integration tests                                               |
| Minimum delay between sends                     | Per-sender gap slot reserved atomically in Redis (default 2 s); per-campaign delay on top                           | `lua.gap` tests                                                        |
| Emails-per-hour limit, safe across instances    | Atomic Lua seat reservation per sender and per campaign, per window                                                 | `lua.hourly` tests (50 concurrent reservations never exceed the limit) |
| Defer, never drop, keep order                   | `job.moveToDelayed` into a pre-reserved future seat                                                                 | `email.limits` tests, live run                                         |
| Slack OAuth and a live alert on limit hit       | OAuth v2 with `incoming-webhook`, `notifications` queue, one alert per window                                       | `slack.*` tests; real Slack messages                                   |
| Slack disconnect and reconnect without redeploy | The connection is read from the database at send time; a missing one is a quiet skip                                | live disconnect and reconnect                                          |
| 1,000 emails at once                            | Chunked inserts and `addBulk`; worked example; `load:test`                                                          | measured above                                                         |

### Frontend

| Requirement                                             | Implementation                                                                                                   |
| ------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| Real Google login, user info, logout                    | Server-side OAuth code flow, httpOnly JWT cookie; name, email and avatar in the sidebar, Logout in its menu      |
| Dashboard, tabs, Compose button                         | Sidebar with Scheduled and Sent (with counts) and a Compose button, built to match the Figma                     |
| Compose with CSV or text upload and a count             | Subject, body, recipients (type, paste or upload; "N email addresses detected"), start time, delay, hourly limit |
| Scheduled and Sent tables with loading and empty states | One shared `EmailTable` with skeleton rows, empty state, error state with retry, live refresh, Load more         |
| Search                                                  | Debounced search bar backed by Elasticsearch, with highlighted matches                                           |
| Clean code, types, reusable components                  | Shared zod schemas and types in `packages/shared`; a small UI kit in `apps/web/src/components/ui`                |

### The dashboard

The web app follows the Figma frames saved in `design/` (screenshots, because the file owner turned
exports off) and the colours, sizes and fonts measured from them in `design/tokens.md`.

| Screen            | Route         | What it does                                                                       |
| ----------------- | ------------- | ---------------------------------------------------------------------------------- |
| Login             | `/login`      | "Login with Google" (a real OAuth redirect)                                        |
| Scheduled         | `/scheduled`  | Emails that are scheduled, deferred or being sent, soonest first                   |
| Sent              | `/sent`       | Emails that were sent or failed, newest first, with a link to the Ethereal preview |
| Compose New Email | `/compose`    | Recipients, subject, body, delay, hourly limit, Send Later                         |
| Email detail      | `/emails/:id` | The message, its delivery status and timeline, and the Ethereal preview link       |

- **Live updates.** Both lists and the sidebar counts refresh every 5 seconds while the tab is
  visible, so statuses change on screen as the worker sends. Rows load 25 at a time with **Load
  more** (keyset paging, exact to the microsecond).
- **Status pills.** A waiting email shows its planned time (`Tue 9:15:12 AM`, in your timezone). A
  deferred email says on hover why and from when to when it moved. A failed email shows the SMTP
  error on hover.
- **Compose.** Type or paste addresses, or use **Upload List** (or drop a file on the To row) with
  a `.csv` or `.txt` file up to 5 MB. Every email address in the file is found, whatever the
  columns are called. The line under the field says how many were found, how many repeats were
  removed and how many were invalid. **Send** starts now; the clock icon opens **Send Later** (a
  date-time field and presets) and turns the button into **Send Later**. Pressing Send twice with
  the same content can only schedule once, because every submission carries an `Idempotency-Key`.

**Where the app differs from the Figma, and why.** The Figma shows some things the backend does
not have. Nothing on screen is a dead control.

- **Plain-text editor.** Emails are sent and stored as plain text. The editor keeps the toolbar
  from the design, and the buttons that plain text can honour work (undo, redo, numbered and
  bulleted lists, quote, indent, outdent). Bold, italic, underline, strikethrough, alignment and
  text size are shown greyed out with a "plain-text emails" tooltip.
- **Left out:** the email and password fields on the login card (login is Google only), image
  attachments, the star, archive and trash buttons, and the filter icon beside the search bar.
- **Added:** the Slack connect control and a **Queue dashboard** link in the sidebar, because the
  spec asks for them and the Figma has no place for them; the time a finished email went out, at
  the right edge of its row; the delivery panel on the detail page; and "Rotate across all
  senders" in the From list.
- **Logo.** The "ONB" wordmark could not be exported, so a pixel-style stand-in is drawn in
  `apps/web/src/components/ui/Logo.tsx`. Replace its contents with the real artwork.
- **Email addresses** are shown where the Figma shows names, because an email only has an address.

## Assumptions, shortcuts and trade-offs

- **Fixed UTC windows.** Hourly windows are fixed epoch windows (UTC clock hours). A fixed window
  can allow up to twice the limit around a boundary, but the per-sender gap caps bursts anyway. A
  sliding window is a possible improvement.
- **SMTP exactly-once is impossible in general.** One tiny window remains: the process dies after
  the SMTP server accepts a message but before the Redis marker is written (microseconds apart).
  The email could then be sent twice. The deterministic `Message-ID` (`<email-id@reachinbox.local>`)
  lets real providers deduplicate. Everything else is covered.
- **Lua scripts need a standalone Redis.** The keys are derived inside the script, so Redis
  Cluster would need hash tags.
- **Clocks are assumed to be in sync** across instances: windows and gap slots are computed from
  each worker's own clock.
- **Order inside a window is not strictly guaranteed.** It is exact between windows, but jobs due
  at the same moment run with concurrency 5 and can swap places within a window.
- **Crash recovery is not instant.** A worker killed mid-send delays that one email by about 2 to
  4 minutes (lock 60 s, stalled check 30 s, stale claim 2 min).
- **Failed attempts consume a seat**, and the seat of an attempt whose worker died is not refunded.
- **Elasticsearch is eventually consistent** (about a second). List rows are read from Postgres,
  so what you see is current; the index only decides which emails match.
- **Shared sender pool.** Senders belong to the system, not to a user: every user's campaigns draw
  from the same Ethereal senders. The Slack alert goes to the campaign owner's connection.
- **Slack uses the `incoming-webhook` scope**, so alerts go to one channel; reconnect to change it.
  ngrok is needed locally because Slack requires an HTTPS redirect URL.
- **One alert per window where emails were refused**, which is what the spec's pseudocode does; the
  prose describes one alert per filled window. When the campaign's limit binds, the alert is per
  campaign and window, so three senders do not send three alerts.
- **Caps:** 10,000 recipients per campaign (`MAX_RECIPIENTS_PER_CAMPAIGN`) and 5 MB per upload.
- **The 60 s demo window.** `RATE_LIMIT_WINDOW_SECONDS=60` exists so the rollover is visible on
  camera. The production default is one hour.
- **Bull Board is open to every signed-in user**, which is fine for a take-home but should be
  limited to admins in a real deployment. It is protected by the same login as the API.
- **Sessions** are 7-day JWTs. There is no revocation list; deleting a user ends their session,
  because the user is read from Postgres on every request.
- **Plain-text emails only**, and no attachments (see the dashboard notes above).
- **The form uses the shared zod schema with plain React state**, not `react-hook-form`. The
  compose form is built from custom controls (chips, popover, editor), and one schema validates it
  and the API alike.
- **Dependency audit.** `npm audit --omit=dev` reports 0 vulnerabilities in what runs in
  production. The remaining moderate advisories are in development tooling (an old `esbuild`
  bundled inside `drizzle-kit`, which only affects its dev server) and are not fixed by forcing a
  breaking upgrade.
- **The Ethereal accounts are throwaway** and nothing is ever delivered to a real mailbox.

## Testing

```bash
npm test          # API and web
npm run lint
npm run build
```

The tests need `npm run infra:up`. They run against the real Postgres (a separate
`reachinbox_test` database), the real Redis and the real Elasticsearch, under their own key
prefixes and index (`ri-test`, `bull-test`, `emails-test`), so they never touch your development
data. They cover:

- both Lua scripts under heavy concurrency, including several separate Redis connections
- the planner, the campaign API (validation, idempotency, jobs with the right delays) and the
  email processor: claim, send and finalize, terminal statuses as no-ops, recovery from the sent
  marker without a resend, and permanent errors going straight to `failed`
- real BullMQ workers hitting the hourly limit and rolling over to the next window
- boot reconciliation (delete a job, run it, and the job is back with the same id)
- the Slack notifier (no connection means a quiet skip, a dead webhook marks the connection
  revoked, one alert per window)
- the search index (stale writes lose, deleted rows are removed, an outage retries and catches
  up), the search and list endpoints, and `es:reindex`
- every script exits when it is done (a script that leaves a connection open would hang)
- on the web side: lead parsing edge cases, the status pills, the lists and their states, search
  debouncing, the compose flow end to end, and the detail page

### Restart check

1. Schedule 20 emails 5 seconds apart, and let 3 of them send.
2. Stop the API and the worker (Ctrl+C), wait a minute, and start them again.
3. All 20 end up `sent`, exactly once, and `npm run check:duplicates` prints `0 duplicates`.

A worker killed with `kill -9` in the middle of a send is also safe: BullMQ notices the dead lock
and re-queues the job, and the processor either finishes the bookkeeping from the sent marker or
sends it once.

### Duplicate check

```bash
npm run check:duplicates
```

`send_log` gets one append-only row per SMTP acceptance, written in the same transaction that
marks the email sent. The command prints any email that has more than one row, or `0 duplicates`,
and exits with status 1 if it finds any.

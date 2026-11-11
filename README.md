# ReachInbox Email Job Scheduler

> Demo video: _link added at submission_

A full-stack email job scheduler. An Express API accepts scheduling requests and stores them in
Postgres. BullMQ delayed jobs in Redis fire each email at its scheduled time (no cron anywhere),
workers send through Ethereal SMTP with a per-sender minimum gap and an hourly limit enforced in
Redis, Slack is told when a limit is hit, Elasticsearch makes emails searchable, and a React
dashboard shows the scheduled and sent lists.

> This README is a skeleton. Sections marked _Phase N_ are filled in as those phases are built.

## Quick start

### Prerequisites

- Node.js 24 LTS (22 and 26 also work) and npm
- Docker Desktop, running, with at least 4 GB of RAM (Elasticsearch alone needs about 1 GB)
- Free ports: 5173 (web), 4000 (API), 5432 (Postgres), 6379 (Redis), 9200 (Elasticsearch)

### Run it

```bash
cp .env.example .env
# Generate two different secrets and paste them into .env as SESSION_SECRET and ENCRYPTION_KEY:
openssl rand -base64 32
# Add the Google client ID and secret to .env (see "Google OAuth setup" below)
npm install
npm run infra:up
npm run db:migrate
npm run senders:create -- --count 3
npm run dev
```

The API and worker refuse to start until `.env` is complete, and the error names the missing
variable. Sign in at http://localhost:5173 with Google.

`npm test` needs the infrastructure running. It uses the separate `reachinbox_test` database
(created by `infra/initdb`) and applies migrations to it automatically.

| What          | URL                                               |
| ------------- | ------------------------------------------------- |
| Web dashboard | http://localhost:5173                             |
| API health    | http://localhost:4000/health                      |
| Bull Board    | http://localhost:4000/admin/queues (log in first) |

`npm run dev` starts four processes with coloured prefixes: the shared-package type watcher, the
API, the worker and the web app.

## Running the pieces separately

Infrastructure only: `npm run infra:up` (stop with `npm run infra:down`; data stays in named volumes).

| Process | Command              | Notes                                                                   |
| ------- | -------------------- | ----------------------------------------------------------------------- |
| API     | `npm run dev:api`    | HTTP only. It never sends email.                                        |
| Worker  | `npm run dev:worker` | Run it twice in two terminals to see multi-instance safety (_Phase 3_). |
| Web     | `npm run dev:web`    | Vite dev server, proxies `/api` to the API.                             |

Production build: `npm run build`, then `npm run start:api` and `npm run start:worker`.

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
its **Messages**. Each sent email also gets a preview URL, saved on the email row.

Run the command again to add more senders, or if an Ethereal account ever stops working.
Campaigns choose a single sender or **rotate** across all active senders.

### Calling the API with curl

Every `/api` route except login needs the session cookie. After you have logged in once with
Google, this prints a cookie for your user (development only):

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
lowercased and deduplicated, and the response reports `duplicatesRemoved`. Watch the delayed jobs
in Bull Board while you are logged in.

### Environment variables

_Phase 7 adds the full variable table._ Every variable lives in `.env.example`, which is the
source of truth for names and defaults.

## Google OAuth and Slack app setup

### Google OAuth setup

Login is a real server-side Google OAuth code flow (PKCE, state check, ID token verified
against your client ID). Only the non-sensitive scopes `openid email profile` are requested, so
Google needs no app verification.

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
   Until all three are set the header shows "Slack not configured" and nothing crashes.
5. **Run the tunnel** in its own terminal while you test Slack: `ngrok http 4000`.

Do not use **Install to Workspace** in the Slack dashboard: the install has to go through the
**Connect Slack** button, because that is the OAuth flow the app implements. On the free plan ngrok
shows a one-time "You are about to visit…" page in the browser. Click **Visit Site**.

The header then shows a **Connect Slack** button. Once connected it shows the channel, with a menu
to **Send test message** and **Disconnect**. Disconnecting revokes the token with Slack (best effort)
and deletes the stored connection. Connecting again works straight away: the worker reads the
connection from the database every time it sends an alert, so nothing needs a restart.

**What triggers an alert.** The moment an hourly window fills, or the first email is deferred in it,
whichever comes first. A Redis `SET NX` (per user, per limit and per window) lets exactly one worker
queue the alert, so a window produces one message however many emails run into the limit. When the
limit that binds is the **campaign's**, every sender hits it together, so the alert is per campaign
and window rather than per sender. If Slack is not connected the alert is skipped quietly. If Slack
answers 404 `no_service` or `channel_not_found` (or 403) the connection is marked revoked and not
retried; any other failure is retried with backoff (`NOTIFICATION_JOB_ATTEMPTS`,
`NOTIFICATION_JOB_BACKOFF_MS`).

## Architecture overview

_Phase 7: diagram, processes, queues, email lifecycle._

### How scheduling works

_Phase 7._

### How persistence on restart is handled

_Phase 7._

### How rate limiting and concurrency are implemented

_Phase 7._ Minimum 2 seconds between sends per sender (configurable with
`MIN_DELAY_BETWEEN_SENDS_MS`).

## Features implemented

_Phase 7._

## Assumptions, shortcuts and trade-offs

_Phase 7._

## Testing

`npm test` runs the unit and integration tests. They need `npm run infra:up`, and they run
against the real Postgres (a separate `reachinbox_test` database) and the real Redis, under their
own key prefixes (`ri-test`, `bull-test`) so they never touch your development data. They cover
both Lua scripts under heavy concurrency (including several separate Redis connections), the
worker's crash recovery, and real BullMQ workers hitting the hourly limit and rolling over to the
next window. `npm run lint` and `npm run build` must also pass.

### Load test

```bash
npm run load:test -- --count 1000 --sender rotate --start-in 30s --user-email you@gmail.com
```

This generates fake recipients (`lead+1@example.com` and so on) and calls the same campaign
service the API uses, so it exercises the real insert, enqueue and rate-limit path. It then prints
the schedule it created and what the limiter is expected to do. To see deferrals within minutes,
start the worker with a short window and a small limit:

```bash
RATE_LIMIT_WINDOW_SECONDS=60 MAX_EMAILS_PER_HOUR_PER_SENDER=5 MIN_DELAY_BETWEEN_SENDS_MS=1000 npm run dev:worker
```

Add `--create` to make a throwaway local user if you have not logged in yet. Emails really are
sent to your Ethereal senders.

### Duplicate check

```bash
npm run check:duplicates
```

`send_log` gets one append-only row per SMTP acceptance, written in the same transaction that
marks the email sent. This prints any email that has more than one row, or `0 duplicates`, and
exits with status 1 if it finds any.

### Restart check

1. Schedule 20 emails 5 seconds apart, and let 3 of them send.
2. Stop the API and the worker (Ctrl+C), wait a minute, and start them again.
3. All 20 end up `sent`, exactly once, and `npm run check:duplicates` prints `0 duplicates`.

A worker that is killed with `kill -9` in the middle of a send is also safe: BullMQ notices the
dead lock and re-queues the job, and the processor either finishes the bookkeeping from the sent
marker or sends it once.

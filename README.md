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
npm run dev
```

The API and worker refuse to start until `.env` is complete, and the error names the missing
variable. Sign in at http://localhost:5173 with Google.

<!-- Phase 2 adds `npm run senders:create -- --count 3`. -->

`npm test` needs the infrastructure running. It uses the separate `reachinbox_test` database
(created by `infra/initdb`) and applies migrations to it automatically.

| What          | URL                                           |
| ------------- | --------------------------------------------- |
| Web dashboard | http://localhost:5173                         |
| API health    | http://localhost:4000/health                  |
| Bull Board    | _Phase 2_: http://localhost:4000/admin/queues |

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

_Phase 2 (Ethereal senders) and Phase 7 (full variable table)._ Every variable lives in
`.env.example`, which is the source of truth for names and defaults.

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

### Slack app setup

_Phase 4 (Slack and ngrok)._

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

`npm test` runs the unit tests. `npm run lint` and `npm run build` must also pass.
_Phase 3 and Phase 7 add the restart and duplicate checks._

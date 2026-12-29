# CarbonShift — Carbon and Cost-Aware Cloud Workload Scheduling

**CarbonShift** is a production carbon- and cost-aware cloud workload
scheduling system for teams that run cloud workloads at scale. It scores every
hour of every cloud region on cost and carbon, then moves deferrable workloads
— backups, reports, batch jobs, ML training — into the greenest windows before
their deadlines. Urgent work runs immediately, in the lowest-carbon region with
live data available.

Brand: **CarbonShift** · Design: black + gold only · Credit: **SAQUE**

## Product overview

Cloud teams schedule work for speed or for cost. The same job run at two
different times can cost a different amount and produce a very different carbon
footprint, because grid carbon intensity changes through the day and cloud
prices differ by region — yet no existing cost tool optimises for both at once.
CarbonShift treats money and carbon as two equal optimisation goals and
schedules each job where it costs least and emits least.

**Who it is for:** platform and infrastructure teams, data teams, and any
organisation that runs recurring batch, backup, reporting, synchronisation or
training workloads in the cloud and wants a defensible, auditable record of
what it scheduled, why, and what it saved.

**What it does, in one paragraph:** a user creates an account, adds workloads
with a duration, a deadline, an instance type and a region preference.
CarbonShift scores every feasible hour in every allowed region with a
**Green Score (0–100)** — `Green Score = round(100 × (0.5 × costScore +
0.5 × carbonScore))`, each component min-max normalised across the candidate
set — and schedules the job in the best window. Every result shows the
before-and-after cost and CO₂, always compared with running now in the user's
default region (or, when that region has no live grid data, in the region the
job was scheduled in — the baseline is always named). Monthly money and carbon
budgets, alerts at 80% and 100%, a full audit log of scheduling decisions, and
CSV savings reports complete the picture.

## How it works

1. **Add a workload** — name, type, class (urgent / deferrable), duration,
   deadline, compute units, instance type, region preference.
2. **Score every window** — for every hour until the deadline, in every allowed
   region **with live carbon data**, the engine computes real cost from the
   real AWS Price List and real CO₂ from live grid intensity, and combines
   them into a Green Score. Regions without a live feed are excluded — never
   estimated.
3. **Run greener, spend less** — the best window wins. You see the
   before-and-after cost and CO₂ for every job, plus the cost and carbon
   components of its Green Score, monthly budgets, and alerts when you
   approach your limits.

### Real data only — no invented numbers

- **Cloud prices: real AWS on-demand prices.** Extracted from the public AWS
  Price List bulk data
  (`https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws/AmazonEC2/current/index.json`)
  and baked into `src/prices.json` with the source and fetch date recorded in
  the file. Six instance types (t3.small, t3.medium, c5.large, m5.large,
  r5.large, g4dn.xlarge) × eleven regions (Mumbai, Ireland, N. Virginia,
  London, Singapore, N. California, Oregon, Frankfurt, Tokyo, Sydney,
  Paris). The app never falls back to a hand-written price: if a price is
  missing, scheduling reports it.
- **Carbon intensity: live grid data only.** The UK Carbon Intensity API
  (`api.carbonintensity.org.uk`, free, no key) provides the current England
  reading and a 48-hour forecast curve for London (eu-west-2). RTE éCO2mix
  open data (free, no key) provides the latest real-time CO2 rate for France
  (eu-west-3, Paris). Electricity Maps provides live readings for all eleven
  regions when
  `ELECTRICITYMAPS_API_KEY` is set. There is no reference dataset, no
  baseline table and no day-profile anywhere in the scheduling path. A region
  with no live feed is shown as **"live data unavailable"** and is never
  scheduled. When no region has live data, scheduling refuses with a clear
  message instead of guessing.
- **Workloads: real-world example workflows.** A new account starts with six
  realistic production jobs (nightly database backup, daily ETL batch, ML
  model training, weekly analytics report, log processing and archival,
  cross-region synchronisation), each with realistic durations, instance
  types, regions and deadlines. They are labelled **"Example"** in the UI,
  are not the user's own jobs, and can be deleted. The user adds their own
  real workloads after that.

Energy use: **0.4 kWh per compute-hour**.

## Run locally

```bash
npm start            # listens on http://localhost:3000
```

Requires Node 20+. Zero dependencies — no install step, no build step.

Open http://localhost:3000, create an account (passwords need 12+ characters
with an uppercase letter, a lowercase letter and a number), and your first
sign-in loads the six example workflows. Schedule any of them to see its
greenest window with real before/after numbers.

### Environment variables

| Variable | Required | Purpose |
|---|---|---|
| `BLOB_READ_WRITE_TOKEN` | Production | Vercel Blob read/write token. When set, all data (users, workloads, budgets, alerts, audit, org) is stored as JSON documents in the private Blob store. When absent (local dev only), data is stored in local JSON files under `data/` (git-ignored). |
| `ELECTRICITYMAPS_API_KEY` | No | Enables live Electricity Maps carbon readings for all eleven regions. Without it, London (UK API) and Paris (RTE éCO2mix) have live data, both free and keyless. |
| `PORT` | No | Port to listen on (default 3000). |
| `NODE_ENV` | No | Set to `production` for `Secure` session cookies. |
| `CARBONSHIFT_DATA_DIR` | No | Overrides the local data directory (used by tests). |

## Architecture

```
src/server.mjs        HTTP server, routing, page rendering, all JSON APIs,
                      security headers, rate limiting, audit log
src/
  engine.mjs          Scheduling engine (pure, zero deps): regions, real AWS
                      prices, live-only intensity, Green Score + components,
                      candidate windows, deadline enforcement, urgent routing
  carbon.mjs          Carbon providers: live UK API (current + 48h forecast),
                      Electricity Maps; unavailable regions are never estimated
  prices.json         Real AWS on-demand prices (extracted from the AWS Price
                      List bulk data; source + fetch date recorded)
  store.mjs           Storage layer: Vercel Blob (REST) or local JSON files
  auth.mjs            scrypt password hashing, session tokens, cookies,
                      password policy
  seed.mjs            6 real-world example workflows + default budgets
  views.mjs           Server-rendered page templates (black + gold)
public/
  style.css           All styling (black + gold only)
  app.js              Client JS: forms, dashboard charts (plain SVG), windows
  manifest.json sw.js favicon.svg icons/   Installable PWA
tests/
  engine.test.mjs     Engine unit tests (live-data fixtures simulate the APIs)
  api.test.mjs        API tests against the real server (UK API stubbed)
aws/
  lambda/             AWS Lambda equivalents of the engine (scheduler,
                      green-score, deadline-checker, carbon-fetcher)
  template.yaml       AWS SAM template (Lambda + DynamoDB + Cognito + Amplify)
  dynamodb/           Table definitions + example-workflow seed data
  cognito/            User pool configuration
  ARCHITECTURE.md     AWS architecture and data flow
docs/
  ARCHITECTURE.md     System architecture
  SECURITY.md         Security model and controls
  DEPLOYMENT.md       Deploying to Vercel and to AWS
  API.md              Full API reference
```

Full detail: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

### Backend: Firebase (production) with a local fallback

Production runs on Firebase (project `carbonshift-edc4b`): Firebase Auth
(email/password) for signup and login, Cloud Firestore for all user data.
The server uses the Firebase REST APIs with the user's own ID token, so
Firestore security rules (`firestore.rules`) enforce per-user isolation.
Email verification is required before scheduling. Without the Firebase env
vars (`FIREBASE_API_KEY`, `FIREBASE_PROJECT_ID`) the app falls back to
scrypt auth + Vercel Blob / local storage. Full detail: [docs/FIREBASE.md](docs/FIREBASE.md).

### Storage

One JSON document per collection in the Blob store (`carbonshift/users.json`,
`carbonshift/workloads.json`, `carbonshift/budgets.json`,
`carbonshift/alerts.json`, `carbonshift/audit.json`, `carbonshift/org.json`)
or in `data/` locally. Sessions are stored server-side and expire after 30
days; logout and account deletion invalidate them.

### Auth

Email + password signup/login, scrypt password hashing, a 12+ character
password policy (uppercase, lowercase, number), HttpOnly session cookies
(30 days, `Secure` in production), per-user data isolation enforced on every
API route, rate limiting on login (10 failed attempts per 15 minutes per IP)
and signup, change password, delete account, data export (JSON + CSV).

### Budgets, alerts, audit, organisation

Per-user monthly money budget (USD, default $50) and carbon budget (kg CO₂,
default 25 kg), editable in Budgets. Usage is computed from scheduled and
completed workloads. Alerts fire at ≥80% (warning) and ≥100% (exceeded) of
either budget, and whenever a workload is rescheduled. Unread alerts show a
badge in the header.

Every scheduling decision is written to a per-account **audit log** (who, what,
when, which workload, what it saved) — visible on the History page and via
`GET /api/audit`. A **CSV savings report** (workload history with before/after
cost and CO₂) downloads from Settings, History, or `GET /api/export.csv`.
**Organisation settings** (company name, department) live in Settings and
appear on the dashboard and in exported reports.

## API

All JSON, all authenticated except auth + health. Errors are
`{error: "message"}`. Full reference: [docs/API.md](docs/API.md).

| Method & path | Description |
|---|---|
| `POST /api/auth/signup` | Create account (loads 6 example workflows) |
| `POST /api/auth/login` | Log in (HttpOnly session cookie; rate limited) |
| `POST /api/auth/logout` | Log out |
| `GET /api/auth/me` | Current user |
| `PUT /api/auth/me` | Update profile (name, default region) |
| `POST /api/auth/change-password` | Change password |
| `POST /api/auth/delete-account` | Delete account + all its data |
| `GET /api/health` | `{ok, version, storage, carbon: {london: source}}` |
| `GET /api/workloads` | List my workloads |
| `POST /api/workloads` | Create workload (deadline + instance type enforced) |
| `GET /api/workloads/:id` | One workload |
| `PUT /api/workloads/:id` | Edit workload (clears its schedule) |
| `DELETE /api/workloads/:id` | Delete workload |
| `POST /api/workloads/:id/schedule` | Run the engine; returns window + before/after + score components |
| `POST /api/workloads/:id/complete` | Mark completed |
| `GET /api/windows?workloadId=` | Candidate windows with Green Scores + components |
| `GET /api/budgets` | Budgets + usage + percentages |
| `PUT /api/budgets` | Update budgets |
| `GET /api/alerts` | Alerts + unread count |
| `POST /api/alerts/:id/read` | Mark one alert read |
| `GET /api/dashboard` | Totals, workloads, 14-day series, budgets, carbon sources, org |
| `GET /api/audit` | Audit log (scheduling decisions) |
| `GET /api/org` | Organisation settings |
| `PUT /api/org` | Update organisation settings |
| `GET /api/export` | Export all my data as JSON |
| `GET /api/export.csv` | Download the savings report as CSV |
| `POST /api/settings/reset-sample` | Remove example workflows, re-seed the original six |
| `POST /api/contact` | Contact form |

Pages: `/` (landing), `/signup`, `/login`, `/dashboard`, `/workloads`,
`/workloads/:id` (detail + candidate windows), `/schedule`, `/budgets`,
`/alerts`, `/history` (workload history + audit log), `/settings`
(administration: profile, organisation, password, data, delete account),
`/privacy`, `/terms`, `/contact`. Installable PWA via manifest + service
worker + install prompt.

## Tests

```bash
npm test
```

Runs `node --test "tests/*.test.mjs"` (node:test + node:assert only, no test
dependencies). Engine tests use explicit fixtures that simulate live API
responses; API tests run against the real server with the UK Carbon Intensity
API stubbed at the fetch layer, so they are deterministic and offline-safe.

> Note: `node --test tests/` (bare directory form) does not resolve on the Node
> 24 build used here, so the test script uses the quoted glob form above.

## Enterprise readiness

CarbonShift is built to be used by a real company, not evaluated as a
classroom exercise. The controls below are implemented in the product, not
promised in a slide:

- **Security** — scrypt password hashing, 12+ character password policy,
  HttpOnly sessions, security headers on every response (CSP, HSTS,
  X-Content-Type-Options, X-Frame-Options, Referrer-Policy), rate limiting on
  auth endpoints, input validation and a 1 MB body cap on every endpoint, no
  secrets in the repo, no sensitive data in logs. Detail:
  [docs/SECURITY.md](docs/SECURITY.md).
- **Reliability** — graceful errors on every page and API (no blank screens,
  no stack traces to users), a health endpoint, and a clear
  "live data unavailable" state when a data source is down — scheduling
  pauses rather than guessing.
- **Accountability** — a per-account audit log of every scheduling decision,
  CSV savings reports, organisation settings, and per-user data isolation on
  every route.
- **Data integrity** — prices come from the real AWS Price List bulk data
  (source and fetch date recorded in `src/prices.json`); carbon intensity
  comes from live APIs only. Nothing in the scheduling path is invented.
- **Deployment** — Vercel (live product, Firebase backend) and AWS
  (Lambda + DynamoDB + Cognito + Amplify, SAM template in `aws/`). Detail:
  [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md). Firestore rules must be deployed
  before the Firebase backend works — see [docs/FIREBASE.md](docs/FIREBASE.md).

Known limits, stated plainly: worldwide live carbon data needs an Electricity
Maps API key (free tier); without it, only London has live data and money
savings only appear when the scheduled region is cheaper than the baseline
region. Rate limiting is per function instance. Storage is one JSON document
per collection in a private Blob store — suitable for team scale, not for
high-throughput multi-tenant use; the AWS path (DynamoDB) is the scale-out
route.

## Deployment

Live product: Vercel (see [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md)). Push to
GitHub first, then deploy from that exact commit. The AWS path (SAM template
in `aws/`) deploys the same engine as Lambda functions with DynamoDB,
Cognito and Amplify Hosting, in your own AWS account.

# CarbonShift — Carbon and Cost-Aware Cloud Workload Scheduling System

**CarbonShift** is a CCS336 Cloud Services Management mini project. It scores every
hour of every cloud region on cost and carbon, then moves deferrable workloads —
backups, reports, batch jobs, ML training — into the greenest windows before their
deadlines. Urgent work runs immediately, in the lowest-carbon region available.

Brand: **CarbonShift** · Design: black + gold only · Credit: **SAQUE**

## How it works

1. **Add a workload** — name, type, class (urgent / deferrable), duration, deadline,
   compute units, region preference.
2. **Score every window** — for every hour until the deadline, in every allowed
   region, the engine computes real cost from reference pricing and real CO₂ from
   grid carbon intensity, and combines them into a **Green Score (0–100)**:
   `Green Score = round(100 × (0.5 × costScore + 0.5 × carbonScore))`, where each
   component is `1 − (value − min) / (max − min)` across all candidate windows
   (defined as 1 when all values are equal). The cost and carbon components are
   shown separately everywhere, so the trade-off is visible, not hidden in one number.
3. **Run greener, spend less** — the best window wins. Every before/after figure is
   **compared with running now in your default region**, so the baseline is plain
   and reproducible.

### Regions, reference pricing, reference carbon baselines

| Region | Price / compute-hour | Carbon baseline |
|---|---|---|
| ap-south-1 · Mumbai | $0.048 | 620 gCO₂/kWh |
| eu-west-1 · Ireland | $0.052 | 210 gCO₂/kWh |
| us-east-1 · N. Virginia | $0.046 | 380 gCO₂/kWh |
| eu-west-2 · London | $0.058 | 190 gCO₂/kWh |
| ap-southeast-1 · Singapore | $0.055 | 430 gCO₂/kWh |

Energy use: **0.4 kWh per compute-hour**. Carbon intensity varies through the day
with a deterministic day profile (multiplier 0.80 at midday with solar, 1.25 at the
19:00–21:00 evening peak), so results are reproducible and tests are stable.

**Default region is ap-southeast-1 (Singapore).** It is both expensive and
carbon-intensive, which is deliberate: with a cheapest-region default the engine
would show $0.00 money saved, and with a cleanest-region default it would show
0 g CO₂ avoided. With Singapore as the default, every seeded sample workload
saves **both** money and CO₂ at every hour of the day (verified by a test that
sweeps all 5 samples × all 24 start hours). Users can change their default region
in Settings; the baseline shown is always "running now in your default region".

### Verified demo example

Workload: **Nightly database backup**, 3 h, 1 compute unit, any region,
deadline 2027-01-06T19:00:00Z, scheduled at 2027-01-05T19:00:00Z (evening peak),
default region ap-southeast-1 (Singapore). Computed by `src/engine.mjs`:

| | Cost | CO₂ |
|---|---|---|
| **Before — running now in Singapore** | **$0.17** | **645.0 g** |
| **After — us-east-1 (N. Virginia), 2027-01-06 12:00–15:00 UTC** | **$0.14** | **364.8 g** |
| **Saved** | **$0.03** | **280.2 g** |

**Green Score 88** — cost score **100/100**, carbon score **76/100**.
The same example is used in the hero illustration on the home page.

### Live carbon data

- **UK Carbon Intensity API** (`api.carbonintensity.org.uk`, free, no key) — live
  intensity for the London region, server-side fetch with a 5 s timeout.
- **Electricity Maps** — activates only when `ELECTRICITYMAPS_API_KEY` is set.
- Otherwise the built-in regional reference dataset is used.

Every carbon value carries a `source` field (`live-uk`, `live-electricitymaps`, or
`reference`). The UI labels reference data as reference data and live data as live.
If a live source is unreachable, the UI says **"live data unavailable — showing
reference data"** — reference data is never silently presented as live.

## Run locally

```bash
node server.mjs          # listens on http://localhost:3000
```

Requires Node 20+. Zero dependencies — no install step, no build step.

Open http://localhost:3000, create an account, and your first sign-in seeds
5 realistic sample workloads (labelled "Sample", deletable). Schedule any of them
to see its greenest window with real before/after numbers.

### Environment variables

| Variable | Required | Purpose |
|---|---|---|
| `BLOB_READ_WRITE_TOKEN` | Production | Vercel Blob read/write token. When set, all data (users, workloads, budgets, alerts) is stored as JSON documents in the private Blob store. When absent (local dev only), data is stored in local JSON files under `data/` (git-ignored). |
| `ELECTRICITYMAPS_API_KEY` | No | Enables the live Electricity Maps carbon provider. |
| `PORT` | No | Port to listen on (default 3000). |
| `NODE_ENV` | No | Set to `production` for `Secure` session cookies. |
| `CARBONSHIFT_DATA_DIR` | No | Overrides the local data directory (used by tests). |

## Architecture

```
server.mjs            HTTP server, routing, page rendering, all JSON APIs
src/
  engine.mjs          Scheduling engine (pure, zero deps): regions, pricing,
                      day-profile intensity, Green Score + components,
                      candidate windows, deadline enforcement, urgent routing
  carbon.mjs          Carbon providers: live UK API, Electricity Maps, reference
  store.mjs           Storage layer: Vercel Blob (REST) or local JSON files
  auth.mjs            scrypt password hashing, session tokens, cookies
  seed.mjs            5 sample workloads + default budgets
  views.mjs           Server-rendered page templates (black + gold)
public/
  style.css           All styling (black + gold only, no blue/green)
  app.js              Client JS: forms, dashboard charts (plain SVG), windows
  manifest.json sw.js favicon.svg icons/   Installable PWA
tests/
  engine.test.mjs     Engine unit tests
  api.test.mjs        API tests against the real server
```

### Storage

One JSON document per collection in the Blob store (`carbonshift/users.json`,
`carbonshift/workloads.json`, `carbonshift/budgets.json`, `carbonshift/alerts.json`)
or in `data/` locally. Sessions are stored server-side and expire after 30 days;
logout and account deletion invalidate them.

### Auth

Email + password signup/login, scrypt password hashing, HttpOnly session cookies
(30 days), per-user data isolation enforced on every API route, change password,
delete account, data export (JSON), reset sample data.

### Budgets & alerts

Per-user monthly money budget (USD, default $50) and carbon budget (kg CO₂,
default 25 kg), editable in Budgets/Settings. Usage is computed from scheduled
and completed workloads. Alerts fire at ≥80% (warning) and ≥100% (exceeded) of
either budget, and whenever a workload is rescheduled. Unread alerts show a badge
in the header.

## API

All JSON, all authenticated except auth + health. Errors are `{error: "message"}`.

| Method & path | Description |
|---|---|
| `POST /api/auth/signup` | Create account (seeds 5 sample workloads) |
| `POST /api/auth/login` | Log in (HttpOnly session cookie) |
| `POST /api/auth/logout` | Log out |
| `GET /api/auth/me` | Current user |
| `PUT /api/auth/me` | Update profile (name, default region) |
| `POST /api/auth/change-password` | Change password |
| `POST /api/auth/delete-account` | Delete account + all its data |
| `GET /api/health` | `{ok, version, storage, carbon: {london: source}}` |
| `GET /api/workloads` | List my workloads |
| `POST /api/workloads` | Create workload (deadline enforced) |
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
| `GET /api/dashboard` | Totals, workloads, 14-day series, budgets, carbon sources |
| `GET /api/export` | Export all my data as JSON |
| `POST /api/settings/reset-sample` | Remove sample workloads, re-seed the original five |
| `POST /api/contact` | Contact form |

Pages: `/` (landing), `/signup`, `/login`, `/dashboard`, `/workloads`,
`/workloads/:id` (detail + candidate windows), `/schedule`, `/budgets`, `/alerts`,
`/history`, `/settings`, `/privacy`, `/terms`, `/contact`. Installable PWA via
manifest + service worker + install prompt.

## Tests

```bash
npm test
```

Runs `node --test "tests/*.test.mjs"` (node:test + node:assert only, no test
dependencies). **17 tests, all passing**: 11 engine unit tests (Green Score math
including the equal-cost edge case, window selection, deadline rejection, urgent
lowest-carbon routing, before/after savings positive on both axes, and the
5-samples × 24-hours sweep) and 6 API tests (health, auth rejection, signup
validation, the full signup → login → create → schedule → budgets → alerts flow
including reschedule alerts, per-user isolation + logout, and page rendering).

> Note: `node --test tests/` (bare directory form) does not resolve on the Node
> 24 build used here, so the test script uses the quoted glob form above.

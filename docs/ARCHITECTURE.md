# CarbonShift — Architecture

## Overview

CarbonShift is a server-rendered Node.js web application with zero
dependencies. One HTTP server (`src/server.mjs`) serves pages and JSON APIs;
a pure scheduling engine (`src/engine.mjs`) makes every scheduling decision;
live data comes from public carbon APIs and a real AWS price table extracted
at build time. State lives in one JSON document per collection, in a private
Vercel Blob store in production or local files in development.

```
Browser ──HTTPS──> Vercel Function (src/server.mjs)
                       │  pages + JSON APIs, auth, rate limiting,
                       │  security headers, audit log
                       ├─> src/engine.mjs      Green Score + scheduling
                       │     └─> src/prices.json  real AWS on-demand prices
                       ├─> src/carbon.mjs      live UK API / Electricity Maps
                       │     (5-minute server-side cache)
                       └─> src/store.mjs       Vercel Blob (prod) / data/ (dev)
```

## Components

| Component | Responsibility |
|---|---|
| `src/server.mjs` | HTTP routing, page rendering, all JSON APIs, auth sessions, security headers, rate limiting, audit writes, CSV export. Exports the `http.Server` as default (Vercel Node preset) and listens on `$PORT` when run directly. |
| `src/engine.mjs` | Pure scheduling: regions, Green Score math, candidate windows, deadline enforcement, urgent routing. No I/O except reading `prices.json`. Deterministic given the same inputs. |
| `src/carbon.mjs` | Live carbon providers only. UK Carbon Intensity API (current reading + 48-hour forecast curve for London) and Electricity Maps (when a key is set). Regions without live data are `unavailable` — never estimated. |
| `src/prices.json` | Real AWS EC2 on-demand prices (Linux, shared tenancy) for 6 instance types × 11 regions, extracted from the public AWS Price List bulk data. Records `source` and `fetchedAt`. |
| `src/store.mjs` | Collection storage. Blob REST API when `BLOB_READ_WRITE_TOKEN` is set, otherwise local JSON files under `data/` (or `$CARBONSHIFT_DATA_DIR` in tests). |
| `src/auth.mjs` | scrypt password hashing, session tokens, cookies, password policy. |
| `src/seed.mjs` | The six real-world example workflows + default budgets. |
| `src/views.mjs` | Server-rendered page templates (black + gold). |
| `public/` | Static assets served by the host: CSS, client JS, PWA manifest, icons. |

## Request flow

1. The Vercel Node preset detects `src/server.mjs` (default-exported
   `http.Server`) and serves it as a function; `public/` files are served
   statically.
2. Every response gets security headers (see `docs/SECURITY.md`).
3. Auth routes (`/api/auth/*`, `/api/health`) are public; everything under
   `/api/` otherwise requires a valid HttpOnly session cookie.
4. Scheduling (`POST /api/workloads/:id/schedule`) fetches live intensities
   (5-minute cache), builds live-only overrides, runs the engine, persists
   the result, writes an audit entry, and checks budget alerts.

## Scheduling engine

Inputs per workload: duration, deadline, compute units, instance type, region
preference, class (urgent / deferrable). Inputs per decision: the live
carbon overrides and the real price table.

- **Candidate windows (deferrable):** every hour start from now (rounded up)
  until `deadline − duration`, in every allowed region **with live carbon
  data**. Each candidate carries cost (real AWS price × duration × units),
  CO₂ (duration × 0.4 kWh × live intensity at that hour), and a Green Score.
- **Green Score:** `round(100 × (0.5 × costScore + 0.5 × carbonScore))`,
  each component min-max normalised across the candidate set (1 when all
  values are equal). Best window wins; ties break to lower cost, then
  earliest start.
- **Urgent:** runs immediately in the live region with the lowest current
  carbon intensity.
- **Baseline:** before/after figures compare against running now in the
  user's default region when it has live data; otherwise in the scheduled
  region. The baseline region is named in the result (`baselineRegion`) and
  in the UI.
- **No live data:** if no allowed region has live data, the engine throws a
  clear error and the API returns 400. Nothing is scheduled on invented
  numbers.

## Data model

Collections (one JSON document each):

| Collection | Contents |
|---|---|
| `users` | id, name, email, scrypt password hash, default region, sessions `{tokenHash: {createdAt, expiresAt}}`, seeded flag |
| `workloads` | id, userId, name, type, class, duration, deadline, compute units, instance type, vCPUs, region preference, notes, status, scheduled window, scores, before/after figures, baseline region, history[], `example` flag |
| `budgets` | per-user money + carbon budgets, alert levels, updatedAt |
| `alerts` | id, userId, type, title, message, read, createdAt |
| `audit` | id, userId, userEmail, action, workloadId, workloadName, detail, ip, at (newest 1000 kept) |
| `org` | per-user company name + department |

Sessions expire after 30 days. Per-user isolation is enforced on every
authenticated route: a user can only read or mutate their own records.

## Live data

- **Carbon:** UK Carbon Intensity API, `GET /regional/england` (current) and
  `GET /intensity/{from}/fw48h` (48-hour forecast, aggregated to hourly
  buckets). Electricity Maps `GET /v3/carbon-intensity/latest?zone=...`
  when `ELECTRICITYMAPS_API_KEY` is set. 5-minute server-side cache;
  8-second fetch timeouts.
- **Prices:** `src/prices.json`, extracted from the AWS Price List bulk data
  (`https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws/AmazonEC2/current/index.json`).
  Re-extract to refresh; the fetch date is shown in the app.

## Deployment topology

- **Vercel (live product):** project `carbonshift`, Node preset, private Blob
  store `carbonshift-data`, `BLOB_READ_WRITE_TOKEN` set on the project.
  See `docs/DEPLOYMENT.md`.
- **AWS (scale-out path):** the same engine as Lambda functions
  (`aws/lambda/`), DynamoDB tables, Cognito user pool, Amplify Hosting,
  deployed by the SAM template in `aws/template.yaml`. No AWS resources are
  created by this repo; deployment happens in the operator's own account.

## Key design decisions

1. **Zero dependencies.** No supply-chain surface, no install step, no build
   step. The only outbound calls are the carbon APIs and the Blob API.
2. **Live data or nothing.** A missing live feed is a visible, handled state
   — never a silent estimate. This is the product's core honesty guarantee.
3. **Server-rendered pages + thin client JS.** Pages work without JavaScript
   for reading; interactions use plain `fetch`. No framework to age out.
4. **JSON documents in Blob, not a database, for the Vercel path.** Right for
   team scale and for a zero-dependency server; DynamoDB is the scale-out
   route, and the engine is identical in both.
5. **Audit log as a first-class collection.** Scheduling decisions are
   business decisions; they are recorded with who/what/when by default.

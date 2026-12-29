# CarbonShift — API Reference

Base URL: the deployed product (e.g. `https://carbonshift-saquen6666-8994.vercel.app`).
Local: `http://localhost:3000`.

All responses are JSON. Errors are `{ "error": "<message>" }` with an HTTP
status (400 validation, 401 not signed in, 404 not found, 413 body too large,
429 rate limited). Authenticated routes require the `cs_session` HttpOnly
cookie set by signup/login. No endpoint returns a password hash, a session
token, or a credential.

## Auth

### `POST /api/auth/signup`

Create an account. Loads the six example workflows on first sign-in.

```json
// Request
{ "name": "Ada Lovelace", "email": "ada@example.com", "password": "TestPass123!", "defaultRegion": "eu-west-2" }
// 201 Response
{ "user": { "id": "u_...", "name": "Ada Lovelace", "email": "ada@example.com", "defaultRegion": "eu-west-2", "createdAt": "..." } }
```

Password policy: at least 12 characters, with an uppercase letter, a
lowercase letter and a number. Rate limited: 20 attempts/hour per IP.

### `POST /api/auth/login`

```json
// Request
{ "email": "ada@example.com", "password": "TestPass123!" }
// 200 Response
{ "user": { "id": "u_...", "name": "Ada Lovelace", "email": "ada@example.com", "defaultRegion": "eu-west-2", "createdAt": "..." } }
```

Sets the `cs_session` cookie. Rate limited: 10 failed attempts per 15
minutes per IP (429 with `Retry-After`).

### `POST /api/auth/resend-verification` (auth, Firebase only)

Resends the Firebase email-verification message to the signed-in user.
`200 { "ok": true }`. In fallback mode returns 400.

### `POST /api/auth/logout`

Clears the session. `200 { "ok": true }`.

### `GET /api/auth/me` (auth)

`200 { "user": {...} }`.

### `PUT /api/auth/me` (auth)

```json
// Request
{ "name": "Ada Byron", "defaultRegion": "us-east-1" }
// 200 Response
{ "user": { "...updated user..." } }
```

### `POST /api/auth/change-password` (auth)

```json
// Request
{ "currentPassword": "TestPass123!", "newPassword": "NewPass456!!" }
// 200 Response
{ "ok": true }
```

The new password must meet the password policy.

### `POST /api/auth/delete-account` (auth)

```json
// Request
{ "password": "NewPass456!!" }
// 200 Response
{ "ok": true }
```

Deletes the user record, workloads, budgets, alerts, organisation settings
and audit entries, and clears the session cookie.

## Health

### `GET /api/health` (public)

```json
{ "ok": true, "version": "1.0.0", "storage": "firestore", "backend": "firestore", "firebase": true, "carbon": { "london": "live-uk" } }
```

`storage` / `backend` is `firestore` (production, Firebase env vars set),
`vercel-blob`, or `local` (development). `carbon.london` is `live-uk`,
`live-electricitymaps`, or `unavailable`.

## Workloads (auth)

### `GET /api/workloads`

`200 { "workloads": [ ... ] }`, newest first.

### `POST /api/workloads`

```json
// Request
{
  "name": "Nightly database backup", "type": "backup", "class": "deferrable",
  "durationHours": 3, "deadline": "2027-01-06T19:00:00.000Z",
  "computeUnits": 1, "instanceType": "t3.medium", "regionPreference": "any",
  "notes": "Must finish before the 08:00 refresh"
}
// 201 Response
{ "workload": { "id": "wl_...", "status": "queued", "...": "..." } }
```

`type` is one of `backup | batch | report | sync | ml-training | other`.
`class` is `urgent | deferrable`. `durationHours` is 0–72. `computeUnits`
is 1–64. `instanceType` is one of `t3.small, t3.medium, c5.large, m5.large,
r5.large, g4dn.xlarge`. `deadline` is required for deferrable workloads and
must be after now + duration. `regionPreference` is `any` or a region id.

### `GET /api/workloads/:id` (auth)

`200 { "workload": {...} }` (404 for other users' workloads).

### `PUT /api/workloads/:id` (auth)

Edits a workload; clears its schedule (status back to `queued`).
Same fields as create. `200 { "workload": {...} }`.

### `DELETE /api/workloads/:id` (auth)

`200 { "ok": true }`. Writes an audit entry.

### `POST /api/workloads/:id/schedule` (auth)

Runs the engine and persists the result.

```json
// 200 Response
{
  "workload": { "id": "wl_...", "status": "scheduled", "...": "..." },
  "result": {
    "mode": "deferrable", "region": "eu-west-2",
    "baselineRegion": "eu-west-2",
    "startISO": "...", "endISO": "...",
    "greenScore": 100, "costScore": 100, "carbonScore": 100,
    "costNow": 0.3, "co2NowG": 240,
    "costScheduled": 0.3, "co2ScheduledG": 120,
    "moneySaved": 0, "co2AvoidedG": 120
  }
}
```

400 when the deadline is too soon, when no feasible window exists, or when
no allowed region has live carbon data (the error says so plainly). **403**
in Firebase mode while the account's email is unverified — verify the email
(resend from Settings) and try again. Scheduling writes an audit entry and
may raise budget alerts.

### `POST /api/workloads/:id/complete` (auth)

Marks a scheduled or running workload completed. `200 { "workload": {...} }`.

### `GET /api/windows?workloadId=:id` (auth)

Candidate windows for a deferrable workload, best first (max 60 returned).

```json
{
  "workloadId": "wl_...", "totalWindows": 42,
  "windows": [{ "region": "eu-west-2", "startISO": "...", "endISO": "...",
                "cost": 0.3, "co2G": 120, "greenScore": 100, "costScore": 100, "carbonScore": 100 }],
  "carbon": { "eu-west-2": { "intensity": 100, "source": "live-uk" }, "...": { "intensity": null, "source": "unavailable" } },
  "liveAvailable": true, "liveErrors": []
}
```

Urgent workloads return `windows: []` with a note.

## Budgets (auth)

### `GET /api/budgets`

```json
{
  "budgets": { "moneyBudgetUsd": 50, "carbonBudgetKg": 25 },
  "usage": { "moneyUsed": 1.8, "carbonKgUsed": 0.42 },
  "moneyPct": 3.6, "carbonPct": 1.68
}
```

### `PUT /api/budgets`

```json
// Request
{ "moneyBudgetUsd": 100, "carbonBudgetKg": 50 }
// 200 Response
{ "budgets": { "moneyBudgetUsd": 100, "carbonBudgetKg": 50 } }
```

## Alerts (auth)

### `GET /api/alerts`

`200 { "alerts": [ { "id", "type", "title", "message", "read", "createdAt" } ], "unread": 2 }`.

Alert types: `budget-warning`, `budget-exceeded`, `rescheduled`.

### `POST /api/alerts/:id/read` (auth)

`200 { "alert": {...} }`.

## Dashboard (auth)

### `GET /api/dashboard`

```json
{
  "totals": { "moneySaved": 0.21, "co2AvoidedG": 396, "scheduledCount": 6, "workloadCount": 7, "avgGreenScore": 73 },
  "workloads": [ "..." ],
  "daily": [{ "date": "2026-12-29", "cost": 0.3, "co2Avoided": 120 }],
  "budgets": { "moneyBudgetUsd": 50, "carbonBudgetKg": 25, "usage": { "moneyUsed": 1.8, "carbonKgUsed": 0.42 } },
  "org": { "companyName": "Acme Corp", "department": "Platform Engineering" },
  "carbon": { "values": { "eu-west-2": { "intensity": 100, "source": "live-uk" } }, "liveAvailable": true, "liveErrors": [] }
}
```

## Audit log (auth)

### `GET /api/audit`

Newest first, max 200 entries.

```json
{
  "audit": [{
    "id": "au_...", "userId": "u_...", "userEmail": "ada@example.com",
    "action": "scheduled", "workloadId": "wl_...", "workloadName": "Nightly database backup",
    "detail": "Scheduled in eu-west-2 · London from ... · Green Score 100 · saved $0.00 and 120 g CO₂ vs running now in eu-west-2 · London",
    "ip": "203.0.113.7", "at": "2026-12-29T12:00:00.000Z"
  }]
}
```

Actions: `created`, `scheduled`, `rescheduled`, `completed`, `deleted`,
`budgets-updated`, `org-updated`.

## Organisation (auth)

### `GET /api/org`

`200 { "org": { "companyName": "", "department": "" } }`.

### `PUT /api/org`

```json
// Request
{ "companyName": "Acme Corp", "department": "Platform Engineering" }
// 200 Response
{ "org": { "companyName": "Acme Corp", "department": "Platform Engineering" } }
```

## Export (auth)

### `GET /api/export`

All of the account's data as JSON: user, workloads, budgets, alerts.

### `GET /api/export.csv`

The savings report as a CSV download (`Content-Disposition: attachment`).
Columns: `workload, type, class, instance_type, compute_units, region,
start, end, status, green_score, cost_now_usd, cost_scheduled_usd,
money_saved_usd, co2_now_g, co2_scheduled_g, co2_avoided_g,
baseline_region, created`.

### `POST /api/settings/reset-sample` (auth)

Removes the account's example workflows and re-seeds the original six.
`200 { "ok": true, "count": 6 }`. The user's own workloads are kept.

## Contact

### `POST /api/contact` (public)

```json
// Request
{ "name": "Ada", "email": "ada@example.com", "message": "Hello" }
// 200 Response
{ "ok": true }
```

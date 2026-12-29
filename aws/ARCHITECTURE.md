# CarbonShift — Architecture

## Diagram

```
                         +------------------+
                         |  User's browser  |
                         +--------+---------+
                                  | HTTPS
                                  v
              +-------------------------------------------+
              |  Frontend (static HTML + Node server)     |
              |  Amplify Hosting  — or —  Vercel (live)   |
              +-------------------------------------------+
                                  | REST (API_BASE_URL)
                                  v
                    +---------------------------+
                    |  API Gateway (HTTP API)   |
                    |  /score  /schedule        |
                    |  /deadlines  /carbon      |
                    +-------------+-------------+
                                  |
        +-------------------------+-------------------------+
        |                         |                         |
        v                         v                         v
+---------------+       +-----------------+       +-----------------+
| GreenScore    |       | Scheduler       |       | DeadlineChecker |
| Lambda        |       | Lambda          |       | Lambda          |
| (pure maths)  |       | (Green Score    |       | (watchdog, also |
+---------------+       |  ranking)       |       |  every 15 min)  |
                        +--------+--------+       +--------+--------+
                                 |                         |
              +------------------+------------------+      |
              v                  v                  v      v
   +----------------+  +----------------+  +-------------+ +-----------+
   | DynamoDB       |  | DynamoDB       |  | DynamoDB    | | SNS topic |
   | Workloads      |  | Schedules      |  | Alerts      | | Budget-   |
   | Budgets Users  |  | (windows)      |  | (audit log) | | Alerts    |
   +----------------+  +----------------+  +-------------+ +-----+-----+
                                                              |
                                                              v
                                                    user email (alerts)

        +-----------------+                +----------------------+
        | Cognito         |                | Carbon providers     |
        | CarbonShiftUsers|                | UK Carbon Intensity  |
        | (email sign-in, |                | API (live, no key)   |
        | SRP auth)       |                | Electricity Maps     |
        +-----------------+                | (optional, keyed)    |
                                           +----------------------+
                                                  |
                                                  v
                                        +-----------------+
                                        | CarbonFetcher   |
                                        | Lambda          |
                                        +-----------------+
```

## Data flow

1. **Sign-in.** The browser authenticates against the Cognito User Pool
   (`CarbonShiftUsers`, email sign-in, SRP — no client secret). The ID
   token's `sub` becomes the `userId` partition key in DynamoDB.
2. **Submit a workload.** The frontend `POST`s the workload to
   `/schedule`. The Scheduler Lambda loads the region table (price +
   intensity), builds every candidate window, ranks them by Green Score,
   and writes the winning window to `CarbonShift-Schedules` and the
   workload row to `CarbonShift-Workloads`.
3. **Score a single window.** `POST /score` runs the same maths for one
   region/hour — used by the dashboard to explain a decision ("why this
   hour?") and by the Green Score display.
4. **Live carbon data.** `GET /carbon` calls the CarbonFetcher Lambda,
   which fetches the UK Carbon Intensity API
   (`https://api.carbonintensity.org.uk/regional/england`, free, no key)
   with an 8-second timeout. On any failure it returns
   `source: "unavailable"` with a reason and an empty regions list —
   it never invents numbers.
5. **Watchdog.** Every 15 minutes EventBridge invokes the DeadlineChecker
   Lambda, which scans queued/scheduled workloads (via the `byStatus` GSI)
   and sorts them into breached / needs-rescheduling / ok. Breaches and
   budget crossings are published to the SNS `BudgetAlerts` topic and
   logged in `CarbonShift-Alerts`.

## Where the Green Score is computed

In exactly one place: the scheduler engine. `lambda/scheduler.mjs` holds
the ranking; `lambda/green-score.mjs` holds the underlying cost/energy/CO₂
maths that the scheduler uses for every candidate window. The frontend
ships the same engine code so the app works without AWS, and the Lambda
is the authoritative copy once the SAM stack is deployed. There is no
second implementation to drift.

## Green Score formula

For a deferrable workload, every candidate window (one hour-start × one
region, from now until deadline − duration) is scored:

```
energyKwh   = durationHours × 0.4
costUSD     = durationHours × pricePerHour
co2Grams    = energyKwh × intensityGPerKwh        (intensity at that hour)

costScore   = (maxCost   − costUSD)  / (maxCost   − minCost)
carbonScore = (maxCarbon − co2Grams) / (maxCarbon − minCarbon)
              (both are 1 when every candidate is equal)

Green Score = round(100 × (0.5 × costScore + 0.5 × carbonScore))
```

The highest Green Score wins; ties break to the lower cost, then the
earlier start. Urgent workloads skip scoring entirely and run now in the
allowed region with the lowest current intensity.

## Region and price tables (real AWS Price List data)

The Lambda scheduler takes regions, prices and live intensities as **input**
— it embeds no price or carbon table of its own. Prices come from the real
AWS Price List bulk data (the same table the app ships in `src/prices.json`:
six instance types × five regions, with source and fetch date recorded).
Carbon intensities come only from live APIs (UK Carbon Intensity API for
London, Electricity Maps elsewhere when a key is set). There is no static
intensity table anywhere: a region with no live data is not scheduled.

Regions: ap-south-1 (Mumbai), eu-west-1 (Ireland), us-east-1 (N. Virginia),
eu-west-2 (London), ap-southeast-1 (Singapore).

Energy constant: **0.4 kWh per compute-hour**.

## Worked example (verified — `lambda/test-event.json`)

Workload: "Nightly ETL Batch", deferrable, 4 hours, deadline
2026-12-30T06:00:00Z, submitted 2026-12-29T12:00:00Z.

- Candidate windows: 15 hour-starts × 5 regions = **75**.
- Chosen window: **N. Virginia (us-east-1), 2026-12-30 01:00–05:00 UTC**.
- Green Score: **80** (costScore 1.00, carbonScore 0.60).
- Run now (London, 190 gCO₂/kWh): **$0.232**, **304 g CO₂**.
- Scheduled window: **$0.184**, **552 g CO₂**.
- Savings: **$0.048** cheaper, **248 g CO₂ more** — the 50/50 weighting
  rewards the cheapest region; the cleanest window (London 02:00,
  192 g CO₂) scores only 50 because it is also the most expensive.
  That trade-off is the point of the product, not a defect.

# CarbonShift — Data Sources

Every number CarbonShift shows traces to one of the sources below. Nothing
in the scheduling path is invented, estimated, or hard-coded. When a source
is down, the product says so and pauses scheduling — it never substitutes a
made-up value.

## Carbon intensity (live only)

### UK Carbon Intensity API — London (eu-west-2)

- **Provider:** National Grid ESO, `https://api.carbonintensity.org.uk`
- **Cost / key:** free, no key.
- **Endpoints used:**
  - `GET /regional/england` — current half-hour intensity for England
    (includes London). Response: `data[0].data[0].intensity.actual`
    (falls back to `forecast` when `actual` is not yet published).
  - `GET /intensity/{from}/fw48h` — 48-hour forecast, half-hourly slots.
    `{from}` must be `YYYY-MM-DDTHH:MMZ`, **not URL-encoded** (the API
    returns 400 for `%3A` colons). Slots are aggregated to hourly buckets
    (mean of the two half-hours) keyed by hour-start ISO.
- **Refresh:** server-side cache of 5 minutes; fetch timeout 8 seconds.
- **Used for:** current intensity for London, and the hourly curve that lets
  the scheduler move work to lower-carbon hours (the midday solar dip and
  the evening peak are real, from this feed).
- **Failure mode:** both endpoints failing marks London `unavailable`. If
  the forecast fails but the current reading works, the region stays live
  on the flat current reading and the forecast error is reported.

### RTE éCO2mix — Paris (eu-west-3)

- **Provider:** RTE (French transmission system operator), open data portal
  ODRÉ, `https://opendata.reseaux-energies.fr`
- **Cost / key:** free, no key.
- **Endpoint used:** `GET /api/explore/v2.1/catalog/datasets/eco2mix-national-tr/records?limit=1&order_by=date_heure%20DESC&where=taux_co2%20IS%20NOT%20NULL`
  — the latest real-time 15-minute row with a CO2 rate. Response field:
  `results[0].taux_co2` (gCO2/kWh), `results[0].date_heure`.
- **Verified live:** 2026-12-29 07:21 UTC — latest row 2026-12-29T07:00Z,
  16 gCO2/kWh, consumption 54,577 MW.
- **Used for:** current intensity for Paris. RTE publishes no CO2 forecast,
  so the engine uses the current value flat (the same fallback it uses for
  any live region without a curve).
- **Staleness guard:** a reading older than 2 hours, or dated in the future
  by more than 1 hour, is rejected and the region is marked unavailable.
  A null `taux_co2` is rejected, never treated as zero.
- **Evaluated and NOT used:** Kardashev Labs US grid API
  (`data.kardashevlabs.org/carbon/latest`, no key) — returns real data, but
  most ISOs were 11 days stale at check time and one timestamp was dated in
  the future, so it is not reliable enough to steer scheduling. Electricity
  Maps remains the key-gated path for US and other regions.

### Electricity Maps — all regions (optional)

- **Provider:** Electricity Maps, `https://api.electricitymap.org`
- **Cost / key:** free tier, key required — `ELECTRICITYMAPS_API_KEY`.
- **Endpoint:** `GET /v3/carbon-intensity/latest?zone={zone}` with header
  `auth-token: <key>`. Zone map (in `src/carbon.mjs`): Mumbai `IN-MH`,
  Ireland `IE`, N. Virginia `US-MIDA-PJM`, London `GB`, Singapore `SG`.
- **Used for:** live current intensity for Mumbai, Ireland, N. Virginia and
  Singapore when a key is configured. Without a key, those regions are
  `unavailable` and are never scheduled.
- **Failure mode:** any non-200 or missing value marks that region
  `unavailable`; other regions are unaffected.

> Zone mapping note: Electricity Maps zones change over time. The zone map
> lives in `src/carbon.mjs` (`EM_ZONES`). If a zone returns 404, that region
> becomes `unavailable` (honest) — check the zone list in the Electricity
> Maps docs and update the map. Do not substitute another region's value.

## Cloud prices (real AWS Price List)

- **Provider:** AWS Price List Service (public bulk data, no key).
- **Index:** `https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws/AmazonEC2/current/index.json`
- **Table:** `src/prices.json` — extracted at build time by
  `scripts/fetch-prices.mjs`, never hand-written. Shape:
  `prices[instanceType][regionId]` in USD per instance-hour, plus
  `instanceTypes` (vCPU / memory per type), `source`, `fetchedAt` and
  `offerVersion`. A cell that cannot be found in the bulk data is `null`,
  never invented — and the engine throws on a missing price instead of
  scheduling without one.
- **Filters:** On-Demand, Linux, shared tenancy, no pre-installed software,
  `capacitystatus: Used`.
- **Coverage:** 6 instance types (t3.small, t3.medium, c5.large, m5.large,
  r5.large, g4dn.xlarge) × 11 regions (ap-south-1, eu-west-1, us-east-1,
  eu-west-2, ap-southeast-1, us-west-1, us-west-2, eu-central-1,
  ap-northeast-1, ap-southeast-2, eu-west-3) = 66 cells.
- **Freshness:** the fetch date is shown on the home page next to the price
  table. Re-run `node scripts/fetch-prices.mjs` to refresh. Prices change;
  a stale table is visible, not silent.
- **Failure mode:** a missing or unreadable `prices.json` renders the home
  page with a "Price table unavailable" card and makes scheduling refuse
  with a clear error.

## Timezones (display only — the engine is UTC)

- Every deadline is stored as a UTC instant. The user types wall time in
  their own timezone (set at signup, changeable in Settings); the browser
  converts it to UTC with the DST-aware algorithm in `src/timezone.mjs`
  (mirrored in `public/app.js`), and every date is displayed in that zone.
- DST rules are explicit and tested (`tests/timezone.test.mjs`, 11 tests):
  a wall time inside the spring-forward gap resolves to the first valid
  time after the gap; a wall time inside the fall-back overlap resolves
  to the first occurrence. Tested zones: India (Asia/Kolkata), UK
  (Europe/London), US East (America/New_York), US West
  (America/Los_Angeles), Singapore (Asia/Singapore), Germany
  (Europe/Berlin), Australia (Australia/Sydney) — including
  midnight-crossing deadlines.
- A wrong timezone never corrupts a schedule: the conversion is pure and
  the stored instant is what the engine uses.

## Example workflows (seed data, not live data)

The six example workflows (nightly database backup, daily ETL batch, ML
model training, weekly analytics report, log processing and archival,
cross-region data sync) are **real-world workflow profiles** — realistic
names, durations, instance types, regions and deadlines for jobs real teams
run. They are labelled "Example" in the UI, are not presented as the user's
own jobs, and can be deleted. Their *parameters* are realistic; their *cost
and CO₂* are always computed live from the sources above, never stored.

## What is NOT a data source

- There is no built-in reference carbon dataset, no day-profile, no baseline
  table. Earlier versions had one; it was removed. `grep -r "reference" src/`
  finds nothing in the scheduling path.
- The hero illustration on the home page shows no specific savings figures.
- The AWS artefacts under `aws/` take regions, prices and intensities as
  **input** to the Lambda scheduler; they embed no price or carbon table.

## Freshness and failure summary

| Source | Freshness | On failure |
|---|---|---|
| UK current | 5-min cache | Region `unavailable` |
| UK 48h forecast | 5-min cache | Flat current reading used; error noted |
| Electricity Maps | 5-min cache | Region `unavailable` |
| AWS Price List table | Extracted at build; date shown | Scheduling refuses; home shows "unavailable" |
| Example workflows | Seed data, labelled | User can delete; app works with zero workloads |

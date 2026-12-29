# CarbonShift — Algorithm

The scheduling engine (`src/engine.mjs`) is pure and deterministic: given the
same workload, the same live carbon data and the same price table, it always
produces the same decision. No machine learning, no hidden weights, no
black-box numbers — every score on screen can be recomputed from the inputs
shown next to it.

## Inputs

Per workload:

| Field | Meaning |
|---|---|
| `durationHours` | How long the job runs (0.5–72 h) |
| `deadline` | Latest acceptable finish time (deferrable jobs only) |
| `computeUnits` | Parallel compute units (1–64) |
| `instanceType` | EC2 instance type (t3.small … g4dn.xlarge) |
| `regionPreference` | `any` (all regions) or one region id |
| `class` | `deferrable` (schedule in the greenest window) or `urgent` (run now) |

Per decision:

| Input | Source |
|---|---|
| Carbon intensity per region per hour | Live only — see `docs/DATA_SOURCES.md` |
| Price per instance-hour per region | Real AWS Price List table, `src/prices.json` |
| Energy constant | 0.4 kWh per compute-hour (fixed, documented) |

## The two primitives

**Cost of a run** — in a region, for a duration, with N compute units:

```
cost = durationHours × computeUnits × pricePerHour(instanceType, region)
```

`pricePerHour` reads `src/prices.json` (`prices[instanceType][region]`) and
**throws** when a real price is missing. A missing price is never replaced by
an estimate.

**CO₂ of a run** — same run, at a given start time:

```
co2G = durationHours × computeUnits × 0.4 kWh × intensityAt(region, start)
```

`intensityAt` reads the live intensity for the region at the window's start
hour: the UK 48-hour forecast curve when the hour is inside it, otherwise the
latest live reading. If the region has no live data at all, it **throws** —
the region is excluded from scheduling entirely.

## Green Score

For one workload, the engine first builds the full candidate set (below) and
finds the minimum and maximum cost and CO₂ across it. Each candidate is then
scored on both axes, min-max normalised across that set:

```
costScore   = 1 − (cost − minCost) / (maxCost − minCost)      [1 if all equal]
carbonScore = 1 − (co2  − minCo2)  / (maxCo2  − minCo2)       [1 if all equal]
greenScore  = round(100 × (0.5 × costScore + 0.5 × carbonScore))
```

- `costScore` and `carbonScore` are shown as integers 0–100 next to every
  Green Score, so a user can see whether a window wins on price, on carbon,
  or on both.
- The 50/50 weighting is deliberate and visible: a window that is cheapest
  but dirtiest and a window that is cleanest but priciest can tie — the tie
  is broken by lower cost, then earliest start. The trade-off is shown on the
  workload page (cheapest window vs greenest window vs chosen window).
- Scores are **relative to the candidate set**, not absolute: a Green Score
  of 100 means "the best of everything feasible for this workload before its
  deadline", not "zero carbon". The UI states this.

## Candidate windows (deferrable workloads)

Every hour start from now (rounded up to the next whole hour) until
`deadline − duration`, in every allowed region **with live carbon data**.
Regions without live data are excluded before scoring — they never appear.

```
candidates = for each hour start t in [nowRoundedUp, deadline − duration]:
               for each live region r:
                 { region: r, start: t, end: t + duration,
                   cost: costOfRun(r, ...), co2G: co2OfRun(r, t, ...) }
```

The winner is the highest Green Score; ties break to lowest cost, then
earliest start. The API returns up to 60 windows, best first
(`GET /api/windows?workloadId=…`).

Complexity: at most (deadline window in hours) × (live regions) candidates —
a 7-day deadline across 11 regions is ~1,850 candidates, each a handful of
arithmetic operations. No search heuristics are needed at this scale.

## Urgent workloads

Urgent jobs skip the window search and run immediately, in the live region
with the lowest **current** carbon intensity. Their Green Score is computed
against the same normalisation, but across the live regions *right now*
(min/max cost and CO₂ of running immediately in each live region), so the
score still means "how good is this choice versus the alternatives now".

## Before / after and savings

Every scheduling result reports:

| Field | Meaning |
|---|---|
| `costNow`, `co2NowG` | Running the job now, in the baseline region |
| `costScheduled`, `co2ScheduledG` | Running it in the chosen window |
| `moneySaved`, `co2AvoidedG` | `max(0, now − scheduled)` — floored at zero |
| `baselineRegion` | The region the "now" figures use, named in the result |

**Baseline region:** the user's default region when it has live data;
otherwise the region the job was scheduled in. It is always named
(`baselineRegion`) and shown in the UI, because "saved vs what?" is the
question that decides whether a saving is real.

**Why savings are floored at zero:** a chosen window can cost *more* than
running now (if it is much cleaner — the 50/50 weighting allows that). The
headline "saved" figure never goes negative, but the before/after cost and
CO₂ are always shown in full next to it, so a trade-off that costs more is
visible, not hidden.

**Honest consequence of live-only data:** with only London live (no
Electricity Maps key), the baseline region and the scheduled region are both
London, and real AWS prices do not vary by hour — so `moneySaved` is $0.00
and only CO₂ savings are real. The product shows that plainly instead of
inventing a money saving. Worldwide live data (Electricity Maps key) is what
unlocks cross-region money savings.

## Deadline-aware queueing

- A deferrable workload whose deadline is before `now + duration` is
  rejected with a clear error — it cannot be scheduled, and the API says so.
- A workload with no feasible window (no live region, or deadline leaves no
  room) returns an empty candidate list and a 400 on schedule — never a
  guessed window.
- Rescheduling re-runs the whole optimisation from the current live data;
  the previous window is kept in the workload's history, and a `rescheduled`
  audit entry + alert are written.

## What the engine deliberately does NOT do

- No forecasting of prices (AWS on-demand prices are flat per hour; the
  table is re-extracted when AWS changes them).
- No carbon prediction beyond the provider's own 48-hour forecast curve.
- No learning from past runs — the decision depends only on the current
  live data, the price table and the workload. That makes every decision
  reproducible and auditable: the audit log entry for a schedule records
  the region, window, Green Score and savings, and the inputs (live
  intensity + price) are the ones the APIs returned at that time.

## Tests

`tests/engine.test.mjs` pins the maths with explicit fixtures: score
normalisation (including the all-equal edge case), window selection and
tie-breaking, deadline rejection, refusal when no live data exists, urgent
routing, and the property that every example workflow saves both money and
CO₂ at every hour of the day under a full live fixture.

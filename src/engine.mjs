// CarbonShift scheduling engine — pure, zero-dependency, deterministic.
//
// REAL DATA ONLY:
// - Money comes from the real AWS Price List table in ./prices.json
//   (extracted from the public AWS Price List bulk data; source and fetch
//   date are recorded in that file). No hand-written prices anywhere.
// - Carbon comes ONLY from live grid data passed in as `overrides`
//   (live UK Carbon Intensity API, or Electricity Maps when a key is set).
//   There is no built-in reference dataset anywhere in the scheduling path:
//   no baselines, no day-profile, no invented numbers. A region with no
//   live data is never scheduled — scheduling refuses with a clear error.

import fs from "node:fs";

export const ENERGY_KWH_PER_COMPUTE_HOUR = 0.4;

export const REGIONS = {
  "ap-south-1": { id: "ap-south-1", name: "Mumbai", label: "ap-south-1 · Mumbai" },
  "eu-west-1": { id: "eu-west-1", name: "Ireland", label: "eu-west-1 · Ireland" },
  "us-east-1": { id: "us-east-1", name: "N. Virginia", label: "us-east-1 · N. Virginia" },
  "eu-west-2": { id: "eu-west-2", name: "London", label: "eu-west-2 · London" },
  "ap-southeast-1": { id: "ap-southeast-1", name: "Singapore", label: "ap-southeast-1 · Singapore" },
  "us-west-1": { id: "us-west-1", name: "N. California", label: "us-west-1 · N. California" },
  "us-west-2": { id: "us-west-2", name: "Oregon", label: "us-west-2 · Oregon" },
  "eu-central-1": { id: "eu-central-1", name: "Frankfurt", label: "eu-central-1 · Frankfurt" },
  "ap-northeast-1": { id: "ap-northeast-1", name: "Tokyo", label: "ap-northeast-1 · Tokyo" },
  "ap-southeast-2": { id: "ap-southeast-2", name: "Sydney", label: "ap-southeast-2 · Sydney" },
  "eu-west-3": { id: "eu-west-3", name: "Paris", label: "eu-west-3 · Paris" },
};

export const REGION_IDS = Object.keys(REGIONS);

export const INSTANCE_TYPES = ["t3.small", "t3.medium", "c5.large", "m5.large", "r5.large", "g4dn.xlarge"];

// --- Real AWS price table (src/prices.json) --------------------------------
let PRICE_TABLE = null;

// Test seam: inject a price table (tests use an explicit table so they never
// depend on the extracted file). Production always uses the extracted file.
export function setPriceTable(table) {
  PRICE_TABLE = table;
}

export function loadPriceTable() {
  if (PRICE_TABLE) return PRICE_TABLE;
  try {
    PRICE_TABLE = JSON.parse(fs.readFileSync(new URL("./prices.json", import.meta.url), "utf8"));
  } catch {
    throw new Error(
      "Real AWS price table missing (src/prices.json) — extract it from the public AWS Price List bulk data"
    );
  }
  return PRICE_TABLE;
}

export function priceTableMeta(priceTable) {
  const t = priceTable || loadPriceTable();
  return { source: t.source, fetchedAt: t.fetchedAt };
}

// USD per hour for one instance of `instanceType` in `regionId`, from the
// real AWS Price List table. Throws when no real price exists — never falls
// back to an invented number.
export function pricePerHour(instanceType, regionId, priceTable) {
  const t = priceTable || loadPriceTable();
  const p = t?.prices?.[instanceType]?.[regionId];
  if (typeof p !== "number") {
    throw new Error(`No real AWS price for ${instanceType} in ${regionId}`);
  }
  return p;
}

// Carbon intensity (gCO2/kWh) for a region at a given Date, from live data
// only. `overrides` maps regionId -> { source, fetchedAt, current, curve }
// where `curve` maps hour-start ISO strings to live forecast intensities
// (UK 48-hour forecast) and `current` is the latest live reading.
// Throws when the region has no live data — never invents a value.
export function intensityAt(regionId, date, overrides = {}) {
  const region = REGIONS[regionId];
  if (!region) throw new Error(`Unknown region: ${regionId}`);
  const ov = overrides[regionId];
  if (!ov) throw new Error(`Live carbon data unavailable for ${regionId}`);
  if (ov.curve) {
    const hour = new Date(date);
    hour.setUTCMinutes(0, 0, 0);
    const v = ov.curve[hour.toISOString()];
    if (typeof v === "number") return v;
  }
  if (typeof ov.current === "number") return ov.current;
  throw new Error(`Live carbon data unavailable for ${regionId}`);
}

// Regions that have live carbon data right now.
export function liveRegionIds(overrides = {}) {
  return REGION_IDS.filter((r) => {
    const ov = overrides[r];
    if (!ov) return false;
    if (typeof ov.current === "number") return true;
    return ov.curve && Object.keys(ov.curve).length > 0;
  });
}

// Does a real AWS price exist for this instance type in this region?
// A missing price is a fact to report, never an exception in the
// scheduling path: a region without a real price is skipped, not fatal.
export function hasRealPrice(instanceType, regionId, priceTable) {
  try {
    return typeof pricePerHour(instanceType, regionId, priceTable) === "number";
  } catch {
    return false;
  }
}

// Split region ids into those with a real price and those without.
export function pricedRegions(regionIds, instanceType, priceTable) {
  const priced = [];
  const unpriced = [];
  for (const r of regionIds) {
    (hasRealPrice(instanceType, r, priceTable) ? priced : unpriced).push(r);
  }
  return { priced, unpriced };
}

export function costOfRun(regionId, durationHours, computeUnits = 1, instanceType = "t3.medium", priceTable) {
  const region = REGIONS[regionId];
  if (!region) throw new Error(`Unknown region: ${regionId}`);
  return round2(durationHours * computeUnits * pricePerHour(instanceType, regionId, priceTable));
}

export function co2OfRun(regionId, durationHours, date, computeUnits = 1, overrides = {}) {
  return round2(
    durationHours * computeUnits * ENERGY_KWH_PER_COMPUTE_HOUR * intensityAt(regionId, date, overrides)
  );
}

export function round2(n) {
  return Math.round(n * 100) / 100;
}

// Green Score — improvement over running the job NOW, not a ranking
// against the other candidate windows.
//
//   costScore   = round(100 × max(0, costNow − cost) / costNow)
//   carbonScore = round(100 × max(0, co2Now − co2) / co2Now)
//   greenScore  = round(100 × (0.5 × costScore/100 + 0.5 × carbonScore/100))
//
// In plain words: the cost score is the percentage of the run-now cost
// saved, the carbon score is the percentage of the run-now CO₂ avoided,
// and the Green Score is their 50/50 average. 0 means scheduling gains
// nothing over running now; 100 would mean free and zero-carbon (the
// theoretical maximum, never reached in practice).
//
// This replaced a min-max normalisation across the candidate set, under
// which the best of a bad set scored 100 while saving nothing — e.g. a
// live schedule of $0.14 / 18 g versus running now at $0.14 / 18 g scored
// 100 (cost 100, carbon 100) with $0.00 saved and 0 g avoided. Under this
// formula that schedule scores 0, and the earlier real-savings case
// ($0.36 / 516 g → $0.15 / 456 g) scores 35 (58% of the cost saved, 12%
// of the CO₂ avoided). The score and the savings shown next to it can
// never disagree again: they measure the same thing against the same
// baseline.
export function scoreVsBaseline(cost, co2, costNow, co2Now) {
  const clamp01 = (x) => Math.min(1, Math.max(0, x));
  const costImp = costNow > 0 ? clamp01((costNow - cost) / costNow) : 0;
  const carbonImp = co2Now > 0 ? clamp01((co2Now - co2) / co2Now) : 0;
  return {
    costScore: Math.round(costImp * 100),
    carbonScore: Math.round(carbonImp * 100),
    greenScore: Math.round(100 * (0.5 * costImp + 0.5 * carbonImp)),
  };
}

// Baseline for the before/after comparison and for Green Score scoring:
// running the job NOW. The region is the user's default region when it has
// live carbon data and a real price for the instance type; otherwise the
// live region where running now is cheapest (ties: lowest current carbon
// intensity, then region id). `regions` limits the pool the fallback may
// pick from (a pinned workload compares against a region it may run in).
// The region is always named in the result, so "saved vs what?" has one
// answer everywhere the score appears.
export function baselineNow({ durationHours, computeUnits = 1, instanceType = "t3.medium", now = new Date(), overrides = {}, defaultRegion, priceTable, regions } = {}) {
  const live = liveRegionIds(overrides);
  const { priced: allPriced } = pricedRegions(live, instanceType, priceTable);
  if (allPriced.length === 0) {
    throw new Error(
      `No real AWS price is available for ${instanceType} in any region with live carbon data right now — the price table is incomplete for this instance type. Scheduling is paused, never guessed.`
    );
  }
  // The default region is the comparison point whenever it has live data
  // and a real price — even for a region-pinned workload, because the
  // question is "what would running now cost me?", not "where may this
  // job run?". Only the fallback (default region unusable) is restricted
  // to the regions the job may run in.
  let region = null;
  if (defaultRegion && allPriced.includes(defaultRegion)) {
    region = defaultRegion;
  } else {
    const pool = regions ? live.filter((r) => regions.includes(r)) : live;
    const { priced } = pricedRegions(pool, instanceType, priceTable);
    if (priced.length === 0) {
      throw new Error(
        `No real AWS price is available for ${instanceType} in any region with live carbon data right now — the price table is incomplete for this instance type. Scheduling is paused, never guessed.`
      );
    }
    region = [...priced].sort(
      (a, b) =>
        costOfRun(a, durationHours, computeUnits, instanceType, priceTable) -
          costOfRun(b, durationHours, computeUnits, instanceType, priceTable) ||
        intensityAt(a, now, overrides) - intensityAt(b, now, overrides) ||
        (a < b ? -1 : a > b ? 1 : 0)
    )[0];
  }
  return {
    region,
    cost: costOfRun(region, durationHours, computeUnits, instanceType, priceTable),
    co2: co2OfRun(region, durationHours, now, computeUnits, overrides),
  };
}

// Candidate windows for a deferrable workload: every hour start from `now`
// (rounded up to the next hour) until deadline - duration, across allowed
// regions THAT HAVE LIVE CARBON DATA. Regions without live data are excluded
// entirely — they are never scored on invented numbers.
// Each candidate carries cost, CO2 and its Green Score, scored against the
// run-now baseline (see scoreVsBaseline): the score is the improvement over
// running the job now, so a window that saves nothing never scores well.
// The baseline is attached to the returned array (candidates.baseline) so
// callers report the same before/after numbers the scores were computed
// against. `defaultRegion` selects the baseline region when it has live
// data and a real price; otherwise the cheapest live region is used.
export function candidateWindows(workload, { now = new Date(), overrides = {}, priceTable, defaultRegion } = {}) {
  const duration = workload.durationHours;
  const deadline = new Date(workload.deadline);
  if (Number.isNaN(deadline.getTime())) throw new Error("Invalid deadline");
  const instanceType = workload.instanceType || "t3.medium";
  const allowed =
    workload.regionPreference && workload.regionPreference !== "any"
      ? [workload.regionPreference]
      : REGION_IDS;
  for (const r of allowed) {
    if (!REGIONS[r]) throw new Error(`Unknown region: ${r}`);
  }
  const strict = workload.flexibility === "strict";
  const pinned = strict ? allowed[0] : null;
  let live = allowed.filter((r) => liveRegionIds(overrides).includes(r));
  // M6 hard constraint: a strict workload is pinned to its region. If the
  // pinned region has no live data, scheduling FAILS with a clear error —
  // it never silently substitutes another region.
  if (strict && live.length === 0) {
    throw new Error(
      `Strict flexibility: pinned region ${pinned} has no live carbon data right now — scheduling fails instead of substituting another region. Try again when live grid data for ${pinned} is back.`
    );
  }
  // A live region with no real AWS price for this instance type is skipped,
  // not fatal: the schedule still works across the regions that do have
  // real prices. The skipped regions are reported on the returned array.
  // (Strict exception: the pinned region has no price, so there is nowhere
  // to run — that fails instead of substituting.)
  const { priced: livePriced, unpriced } = pricedRegions(live, instanceType, priceTable);
  if (strict && live.length > 0 && livePriced.length === 0) {
    throw new Error(
      `Strict flexibility: pinned region ${pinned} has no real AWS price for ${instanceType} — scheduling fails instead of substituting another region.`
    );
  }
  if (livePriced.length === 0) {
    // Nothing live was priced. Report the skipped regions only when there
    // were live regions to skip; with no live data at all the result is a
    // plain empty list (the no-live-data case, not a price case).
    if (unpriced.length === 0) return [];
    const none = [];
    none.unavailableRegions = unpriced.map((r) => ({ region: r, reason: "no-real-price" }));
    return none;
  }
  live = livePriced;
  const start = new Date(now);
  start.setUTCMinutes(0, 0, 0);
  if (start < now) start.setUTCHours(start.getUTCHours() + 1);

  const candidates = [];
  for (let t = new Date(start); t.getTime() + duration * 3600_000 <= deadline.getTime(); t.setUTCHours(t.getUTCHours() + 1)) {
    for (const regionId of live) {
      const end = new Date(t.getTime() + duration * 3600_000);
      candidates.push({
        region: regionId,
        startISO: t.toISOString(),
        endISO: end.toISOString(),
        cost: costOfRun(regionId, duration, workload.computeUnits || 1, instanceType, priceTable),
        co2G: co2OfRun(regionId, duration, t, workload.computeUnits || 1, overrides),
      });
    }
  }
  if (candidates.length === 0) {
    if (unpriced.length > 0) {
      candidates.unavailableRegions = unpriced.map((r) => ({ region: r, reason: "no-real-price" }));
    }
    return candidates;
  }
  if (unpriced.length > 0) {
    candidates.unavailableRegions = unpriced.map((r) => ({ region: r, reason: "no-real-price" }));
  }
  const baseline = baselineNow({
    durationHours: duration, computeUnits: workload.computeUnits || 1,
    instanceType, now, overrides, defaultRegion, priceTable, regions: live,
  });
  for (const c of candidates) {
    const s = scoreVsBaseline(c.cost, c.co2G, baseline.cost, baseline.co2);
    c.greenScore = s.greenScore;
    c.costScore = s.costScore;
    c.carbonScore = s.carbonScore;
  }
  candidates.baseline = baseline;
  // Best first: highest Green Score, then lowest cost, then lowest CO₂,
  // then earliest start. The CO₂ tie-break matters when every candidate
  // scores 0 (nothing beats running now): among equal-cost windows the
  // cleanest still wins, so the engine never moves a job somewhere dirtier
  // than running now when a cleaner equal-cost window exists.
  candidates.sort(
    (a, b) =>
      b.greenScore - a.greenScore ||
      a.cost - b.cost ||
      a.co2G - b.co2G ||
      new Date(a.startISO) - new Date(b.startISO)
  );
  return candidates;
}

// Pick the best window (or null when none exists). The skipped-region list
// from the candidate step is carried on the returned window so callers can
// report exactly which regions were unavailable for this workload.
export function pickBestWindow(workload, opts) {
  const cands = candidateWindows(workload, opts);
  if (!cands.length) return null;
  const best = cands[0];
  best.unavailableRegions = cands.unavailableRegions || [];
  best.baseline = cands.baseline;
  return best;
}

// Validate a workload before scheduling. Throws Error with a clear message.
// `flexibility` (M6 hard constraint): "flexible" (default — region
// substitution allowed) or "strict" (regionPreference is pinned; a strict
// workload with no pinned region is invalid, because there is nothing to
// pin it to).
export function validateWorkload(w) {
  if (!w.name || typeof w.name !== "string" || !w.name.trim()) throw new Error("Name is required");
  if (!["backup", "batch", "report", "sync", "ml-training", "other"].includes(w.type))
    throw new Error("Invalid workload type");
  if (!["urgent", "deferrable"].includes(w.class)) throw new Error("Invalid workload class");
  if (!Number.isFinite(w.durationHours) || w.durationHours <= 0 || w.durationHours > 72)
    throw new Error("Duration must be between 0 and 72 hours");
  if (!Number.isFinite(w.computeUnits) || w.computeUnits < 1 || w.computeUnits > 64)
    throw new Error("Compute units must be between 1 and 64");
  if (w.instanceType && !INSTANCE_TYPES.includes(w.instanceType))
    throw new Error("Invalid instance type");
  if (w.regionPreference && w.regionPreference !== "any" && !REGIONS[w.regionPreference])
    throw new Error("Invalid region preference");
  if (w.flexibility !== undefined && w.flexibility !== null && !["flexible", "strict"].includes(w.flexibility))
    throw new Error('Invalid flexibility: must be "flexible" or "strict"');
  if (w.flexibility === "strict" && (!w.regionPreference || w.regionPreference === "any"))
    throw new Error("Strict flexibility requires a pinned regionPreference — there is no region to pin the workload to");
  if (w.class === "deferrable") {
    if (!w.deadline) throw new Error("Deadline is required for deferrable workloads");
    const d = new Date(w.deadline);
    if (Number.isNaN(d.getTime())) throw new Error("Invalid deadline");
  }
}

// Pure dry-run: runs the scheduler and returns the result without
// persisting anything. The coordinator wires this as
// POST /api/workloads/:id/schedule {dryRun: true}.
export function dryRunSchedule(workload, opts = {}) {
  return scheduleWorkload(workload, opts);
}

// Schedule a workload. Returns the scheduling result with real before/after
// numbers, all computed from the real AWS price table and live carbon data.
// `now` is injectable for tests. `defaultRegion` is the user's default
// region used for the "run now" baseline — the before/after numbers are
// always compared with running now in your default region (when it has live
// carbon data and a real price; otherwise the cheapest live region, and
// `baselineRegion` says which). The Green Score is the improvement over
// that same baseline, so the score and the savings can never disagree.
export function scheduleWorkload(workload, { now = new Date(), overrides = {}, defaultRegion = "eu-west-2", priceTable } = {}) {
  validateWorkload(workload);
  const units = workload.computeUnits || 1;
  const duration = workload.durationHours;
  const instanceType = workload.instanceType || "t3.medium";
  const live = liveRegionIds(overrides);
  if (live.length === 0) {
    throw new Error(
      "Live carbon data is unavailable right now — scheduling needs live grid data, and CarbonShift never schedules on invented numbers. Try again in a few minutes."
    );
  }
  // M6 hard constraint (strict): the pinned region must have live data and
  // a real price, or scheduling fails here — never substitutes. This check
  // runs before the generic paths so the error names the pinned region.
  const strict = workload.flexibility === "strict";
  const pinned = strict ? workload.regionPreference : null;
  if (strict) {
    if (!live.includes(pinned)) {
      throw new Error(
        `Strict flexibility: pinned region ${pinned} has no live carbon data right now — scheduling fails instead of substituting another region. Try again when live grid data for ${pinned} is back.`
      );
    }
    if (!hasRealPrice(instanceType, pinned, priceTable)) {
      throw new Error(
        `Strict flexibility: pinned region ${pinned} has no real AWS price for ${instanceType} — scheduling fails instead of substituting another region.`
      );
    }
  }
  // Regions with live data but no real price for this instance type are
  // skipped everywhere below and reported, never fatal.
  const { priced: livePriced, unpriced: unpricedRegions } = pricedRegions(live, instanceType, priceTable);
  const unavailableRegions = unpricedRegions.map((r) => ({ region: r, reason: "no-real-price" }));
  if (livePriced.length === 0) {
    throw new Error(
      `No real AWS price is available for ${instanceType} in any region with live carbon data right now — the price table is incomplete for this instance type. Scheduling is paused, never guessed.`
    );
  }

  if (workload.class === "urgent") {
    // Run immediately in the priced live region with the lowest current
    // carbon intensity. Unpriced live regions are skipped, not fatal.
    // Strict workloads run only in their pinned region (checked above).
    const urgentPool = strict ? [pinned] : livePriced;
    let bestRegion = urgentPool[0];
    let bestIntensity = Infinity;
    for (const r of urgentPool) {
      const i = intensityAt(r, now, overrides);
      if (i < bestIntensity) {
        bestIntensity = i;
        bestRegion = r;
      }
    }
    const start = new Date(now);
    const end = new Date(now.getTime() + duration * 3600_000);
    const cost = costOfRun(bestRegion, duration, units, instanceType, priceTable);
    const co2 = co2OfRun(bestRegion, duration, start, units, overrides);
    const baseline = baselineNow({ durationHours: duration, computeUnits: units, instanceType, now, overrides, defaultRegion, priceTable });
    const scores = scoreVsBaseline(cost, co2, baseline.cost, baseline.co2);
    return {
      mode: "urgent",
      region: bestRegion,
      baselineRegion: baseline.region,
      startISO: start.toISOString(),
      endISO: end.toISOString(),
      greenScore: scores.greenScore,
      costScore: scores.costScore,
      carbonScore: scores.carbonScore,
      costNow: baseline.cost,
      co2NowG: baseline.co2,
      costScheduled: cost,
      co2ScheduledG: co2,
      moneySaved: round2(Math.max(0, baseline.cost - cost)),
      co2AvoidedG: round2(Math.max(0, baseline.co2 - co2)),
      unavailableRegions,
    };
  }

  // Deferrable: deadline must leave room for the run.
  const deadline = new Date(workload.deadline);
  if (deadline.getTime() < now.getTime() + duration * 3600_000) {
    throw new Error(
      `Deadline is too soon: the workload needs ${duration} hour(s) but the deadline is before now + ${duration} hour(s). Pick a later deadline or shorten the duration.`
    );
  }
  const best = pickBestWindow(workload, { now, overrides, priceTable, defaultRegion });
  if (!best) {
    throw new Error(
      "No feasible scheduling window before the deadline: the regions you allow have no live carbon data right now, or no real AWS price for this instance type. Widen the region preference or try again when live grid data is back."
    );
  }
  // The baseline is the one the candidate scores were computed against, so
  // the before/after numbers and the Green Score always agree.
  const base = best.baseline;
  const costNow = base.cost;
  const co2Now = base.co2;
  return {
    mode: "deferrable",
    region: best.region,
    baselineRegion: base.region,
    startISO: best.startISO,
    endISO: best.endISO,
    greenScore: best.greenScore,
    costScore: best.costScore,
    carbonScore: best.carbonScore,
    costNow,
    co2NowG: co2Now,
    costScheduled: best.cost,
    co2ScheduledG: best.co2G,
    moneySaved: round2(Math.max(0, costNow - best.cost)),
    co2AvoidedG: round2(Math.max(0, co2Now - best.co2G)),
    unavailableRegions: best.unavailableRegions || unavailableRegions,
  };
}

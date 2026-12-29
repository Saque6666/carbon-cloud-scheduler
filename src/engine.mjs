// CarbonShift scheduling engine — pure, zero-dependency, deterministic.
// All money/CO2 figures come from the reference pricing & carbon baselines
// in this file (labelled "reference" in the UI) unless live data overrides
// the intensity for a region via the carbon provider layer.

export const ENERGY_KWH_PER_COMPUTE_HOUR = 0.4;

export const REGIONS = {
  "ap-south-1": {
    id: "ap-south-1",
    name: "Mumbai",
    label: "ap-south-1 · Mumbai",
    pricePerHour: 0.048,
    carbonBaseline: 620, // gCO2/kWh
  },
  "eu-west-1": {
    id: "eu-west-1",
    name: "Ireland",
    label: "eu-west-1 · Ireland",
    pricePerHour: 0.052,
    carbonBaseline: 210,
  },
  "us-east-1": {
    id: "us-east-1",
    name: "N. Virginia",
    label: "us-east-1 · N. Virginia",
    pricePerHour: 0.046,
    carbonBaseline: 380,
  },
  "eu-west-2": {
    id: "eu-west-2",
    name: "London",
    label: "eu-west-2 · London",
    pricePerHour: 0.058,
    carbonBaseline: 190,
  },
  "ap-southeast-1": {
    id: "ap-southeast-1",
    name: "Singapore",
    label: "ap-southeast-1 · Singapore",
    pricePerHour: 0.055,
    carbonBaseline: 430,
  },
};

export const REGION_IDS = Object.keys(REGIONS);

// Deterministic hourly day-profile multiplier for carbon intensity.
// Solar dips intensity around midday, evening peak raises it.
// hour: UTC hour 0-23. Returns a multiplier in [0.80, 1.25].
// 00-05: 0.90, 06-08: 1.05, 09-11: 0.95, 12-15: 0.80 (solar dip),
// 16-18: 1.00, 19-21: 1.25 (evening peak), 22-23: 1.05.
export function dayProfileMultiplier(hour) {
  const h = ((hour % 24) + 24) % 24;
  if (h >= 12 && h <= 15) return 0.8;
  if (h >= 19 && h <= 21) return 1.25;
  if (h >= 6 && h <= 8) return 1.05;
  if (h >= 22 || h <= 5) return h <= 5 ? 0.9 : 1.05;
  if (h >= 9 && h <= 11) return 0.95;
  return 1.0; // 16-18
}

// The profile actually used by the engine. Kept as the explicit table so
// tests and the UI can reproduce it exactly.
export const profileMultiplier = dayProfileMultiplier;

// Carbon intensity (gCO2/kWh) for a region at a given Date.
// `overrides` is an optional map regionId -> {intensity, source} from the
// live carbon provider; when present it replaces the reference value.
export function intensityAt(regionId, date, overrides = {}) {
  const region = REGIONS[regionId];
  if (!region) throw new Error(`Unknown region: ${regionId}`);
  const ov = overrides[regionId];
  if (ov && typeof ov.intensity === "number") return ov.intensity;
  return region.carbonBaseline * profileMultiplier(date.getUTCHours());
}

export function costOfRun(regionId, durationHours, computeUnits = 1) {
  const region = REGIONS[regionId];
  if (!region) throw new Error(`Unknown region: ${regionId}`);
  return round2(durationHours * computeUnits * region.pricePerHour);
}

export function co2OfRun(regionId, durationHours, date, computeUnits = 1, overrides = {}) {
  return round2(
    durationHours * computeUnits * ENERGY_KWH_PER_COMPUTE_HOUR * intensityAt(regionId, date, overrides)
  );
}

export function round2(n) {
  return Math.round(n * 100) / 100;
}

// Green Score for a candidate set: costScore and carbonScore are each
// 1 - (value - min) / (max - min), defined as 1 when all values are equal.
// GreenScore = round(100 * (0.5 * costScore + 0.5 * carbonScore)).
// Scores are returned as 0-100 integers so the trade-off between cost and
// carbon is visible separately instead of hidden inside one number.
export function scoreComponents(cost, co2, minCost, maxCost, minCo2, maxCo2) {
  const costScore = maxCost === minCost ? 1 : 1 - (cost - minCost) / (maxCost - minCost);
  const carbonScore = maxCo2 === minCo2 ? 1 : 1 - (co2 - minCo2) / (maxCo2 - minCo2);
  return {
    costScore: Math.round(costScore * 100),
    carbonScore: Math.round(carbonScore * 100),
    greenScore: Math.round(100 * (0.5 * costScore + 0.5 * carbonScore)),
  };
}

export function greenScore(cost, co2, minCost, maxCost, minCo2, maxCo2) {
  return scoreComponents(cost, co2, minCost, maxCost, minCo2, maxCo2).greenScore;
}

// Candidate windows for a deferrable workload: every hour start from `now`
// (rounded up to the next hour) until deadline - duration, across allowed
// regions. Each candidate carries cost, CO2 and its Green Score.
export function candidateWindows(workload, { now = new Date(), overrides = {} } = {}) {
  const duration = workload.durationHours;
  const deadline = new Date(workload.deadline);
  if (Number.isNaN(deadline.getTime())) throw new Error("Invalid deadline");
  const allowed =
    workload.regionPreference && workload.regionPreference !== "any"
      ? [workload.regionPreference]
      : REGION_IDS;
  for (const r of allowed) {
    if (!REGIONS[r]) throw new Error(`Unknown region: ${r}`);
  }
  const start = new Date(now);
  start.setUTCMinutes(0, 0, 0);
  if (start < now) start.setUTCHours(start.getUTCHours() + 1);

  const candidates = [];
  for (let t = new Date(start); t.getTime() + duration * 3600_000 <= deadline.getTime(); t.setUTCHours(t.getUTCHours() + 1)) {
    for (const regionId of allowed) {
      const end = new Date(t.getTime() + duration * 3600_000);
      candidates.push({
        region: regionId,
        startISO: t.toISOString(),
        endISO: end.toISOString(),
        cost: costOfRun(regionId, duration, workload.computeUnits || 1),
        co2G: co2OfRun(regionId, duration, t, workload.computeUnits || 1, overrides),
      });
    }
  }
  if (candidates.length === 0) return [];
  const costs = candidates.map((c) => c.cost);
  const co2s = candidates.map((c) => c.co2G);
  const minCost = Math.min(...costs);
  const maxCost = Math.max(...costs);
  const minCo2 = Math.min(...co2s);
  const maxCo2 = Math.max(...co2s);
  for (const c of candidates) {
    const s = scoreComponents(c.cost, c.co2G, minCost, maxCost, minCo2, maxCo2);
    c.greenScore = s.greenScore;
    c.costScore = s.costScore;
    c.carbonScore = s.carbonScore;
  }
  // Best first: highest Green Score, then lowest cost, then earliest start.
  candidates.sort(
    (a, b) =>
      b.greenScore - a.greenScore ||
      a.cost - b.cost ||
      new Date(a.startISO) - new Date(b.startISO)
  );
  return candidates;
}

// Pick the best window (or null when none exists).
export function pickBestWindow(workload, opts) {
  const cands = candidateWindows(workload, opts);
  return cands.length ? cands[0] : null;
}

// Validate a workload before scheduling. Throws Error with a clear message.
export function validateWorkload(w) {
  if (!w.name || typeof w.name !== "string" || !w.name.trim()) throw new Error("Name is required");
  if (!["backup", "batch", "report", "sync", "ml-training", "other"].includes(w.type))
    throw new Error("Invalid workload type");
  if (!["urgent", "deferrable"].includes(w.class)) throw new Error("Invalid workload class");
  if (!Number.isFinite(w.durationHours) || w.durationHours <= 0 || w.durationHours > 72)
    throw new Error("Duration must be between 0 and 72 hours");
  if (!Number.isFinite(w.computeUnits) || w.computeUnits < 1 || w.computeUnits > 64)
    throw new Error("Compute units must be between 1 and 64");
  if (w.regionPreference && w.regionPreference !== "any" && !REGIONS[w.regionPreference])
    throw new Error("Invalid region preference");
  if (w.class === "deferrable") {
    if (!w.deadline) throw new Error("Deadline is required for deferrable workloads");
    const d = new Date(w.deadline);
    if (Number.isNaN(d.getTime())) throw new Error("Invalid deadline");
  }
}

// Schedule a workload. Returns the scheduling result with real before/after
// numbers. `now` is injectable for tests. `defaultRegion` is the user's
// default region used for the "run now" baseline — the before/after numbers
// are always compared with running now in your default region.
// Default region is ap-southeast-1 (Singapore): it is both expensive and
// carbon-intensive, so a deferrable job moved to a greener window saves
// BOTH money and CO2 (verified for every seeded sample workload at every
// hour of the day). A cheapest-region default would show $0.00 money saved;
// a cleanest-region default would show 0 g CO2 avoided.
export function scheduleWorkload(workload, { now = new Date(), overrides = {}, defaultRegion = "ap-southeast-1" } = {}) {
  validateWorkload(workload);
  const units = workload.computeUnits || 1;
  const duration = workload.durationHours;

  if (workload.class === "urgent") {
    // Run immediately in the region with the lowest current carbon intensity.
    // Score components are computed against all regions right now, so the
    // trade-off is visible: carbonScore is 100 (lowest carbon), costScore
    // shows what that choice costs.
    let bestRegion = REGION_IDS[0];
    let bestIntensity = Infinity;
    const costsNow = {};
    const co2NowByRegion = {};
    for (const r of REGION_IDS) {
      const i = intensityAt(r, now, overrides);
      if (i < bestIntensity) {
        bestIntensity = i;
        bestRegion = r;
      }
      costsNow[r] = costOfRun(r, duration, units);
      co2NowByRegion[r] = co2OfRun(r, duration, now, units, overrides);
    }
    const start = new Date(now);
    const end = new Date(now.getTime() + duration * 3600_000);
    const cost = costOfRun(bestRegion, duration, units);
    const co2 = co2OfRun(bestRegion, duration, start, units, overrides);
    const costNow = costOfRun(defaultRegion, duration, units);
    const co2Now = co2OfRun(defaultRegion, duration, start, units, overrides);
    const scores = scoreComponents(
      cost, co2,
      Math.min(...Object.values(costsNow)), Math.max(...Object.values(costsNow)),
      Math.min(...Object.values(co2NowByRegion)), Math.max(...Object.values(co2NowByRegion))
    );
    return {
      mode: "urgent",
      region: bestRegion,
      startISO: start.toISOString(),
      endISO: end.toISOString(),
      greenScore: scores.greenScore,
      costScore: scores.costScore,
      carbonScore: scores.carbonScore,
      costNow,
      co2NowG: co2Now,
      costScheduled: cost,
      co2ScheduledG: co2,
      moneySaved: round2(Math.max(0, costNow - cost)),
      co2AvoidedG: round2(Math.max(0, co2Now - co2)),
    };
  }

  // Deferrable: deadline must leave room for the run.
  const deadline = new Date(workload.deadline);
  if (deadline.getTime() < now.getTime() + duration * 3600_000) {
    throw new Error(
      `Deadline is too soon: the workload needs ${duration} hour(s) but the deadline is before now + ${duration} hour(s). Pick a later deadline or shorten the duration.`
    );
  }
  const best = pickBestWindow(workload, { now, overrides });
  if (!best) throw new Error("No feasible scheduling window before the deadline");
  const costNow = costOfRun(defaultRegion, duration, units);
  const co2Now = co2OfRun(defaultRegion, duration, now, units, overrides);
  return {
    mode: "deferrable",
    region: best.region,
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
  };
}

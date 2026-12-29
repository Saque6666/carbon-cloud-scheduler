// CarbonShift — scheduler Lambda
// Node.js 20, zero dependencies.
// Purpose: the scheduling engine behind POST /schedule. Given a workload and
// the regions it may run in, it picks the best hour to run it.
//
// Rules (exactly as described in the CCS336 abstract):
//  - Urgent workloads run NOW, in the allowed region with the lowest
//    current carbon intensity. There is nothing to optimise.
//  - Deferrable workloads are scored across every candidate window:
//    every hour start from now until (deadline - duration), in every
//    allowed region. Each window gets a Green Score — the improvement over
//    running the job NOW in the baseline region (the cleanest allowed
//    region right now, which is also what costNowUSD / co2NowGrams use):
//        Green Score = round(100 x (0.5 x costScore + 0.5 x carbonScore))
//    where costScore is the fraction of the run-now cost saved and
//    carbonScore is the fraction of the run-now CO2 avoided (both clamped
//    at 0, so a window that is worse than running now scores 0 on that
//    axis). A window that saves nothing over running now scores 0 —
//    never 100. The highest Green Score wins; ties break to the lower
//    cost, then the lower CO2, then the earlier start.
//
// Input event:
//   {
//     "nowISO": "2026-12-29T12:00:00Z",        // optional; defaults to now
//     "defaultRegion": "ap-south-1",           // fallback if a region has no data
//     "workload": {
//       "name": "Nightly ETL Batch",
//       "type": "batch",
//       "class": "deferrable",                  // "urgent" | "deferrable"
//       "durationHours": 4,
//       "deadlineISO": "2026-12-30T06:00:00Z",
//       "computeUnits": 4,
//       "regionPreference": "eu-west-2"        // optional; restricts candidates
//     },
//     "regions": [
//       { "id": "eu-west-2", "name": "London", "pricePerHour": 0.058,
//         "intensityNow": 190,
//         "hourlyIntensity": [{ "hourISO": "2026-12-29T12:00:00Z", "gPerKwh": 190 }] }
//     ]
//   }
//
// Success response:
//   { "decision": "scheduled" | "run-now",
//     "window": { "region", "startISO", "endISO" },
//     "greenScore": <0-100, or null for urgent run-now decisions>,
//     "costNowUSD", "costScheduledUSD", "co2NowGrams", "co2ScheduledGrams",
//     "moneySavedUSD", "co2AvoidedGrams", "candidatesConsidered" }
//
// Error response (bad input): { "statusCode": 400, "error": "<reason>" }
//   — including a deferrable workload whose deadline is before now+duration.
//
// Maths: energyKwh = durationHours x 0.4; cost = durationHours x price;
// CO2 = energyKwh x intensity at that hour. Same constants as green-score.mjs.

const KWH_PER_COMPUTE_HOUR = 0.4;
const MS_PER_HOUR = 60 * 60 * 1000;

function badInput(message) {
  return { statusCode: 400, error: message };
}

function isFiniteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value);
}

function round(value, decimals) {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

function toHourStart(date) {
  const d = new Date(date);
  d.setUTCMinutes(0, 0, 0);
  return d;
}

function addHours(date, hours) {
  return new Date(date.getTime() + hours * MS_PER_HOUR);
}

/** Intensity (gCO2/kWh) for a region at a given hour; falls back to the
 *  region's current intensity when no hourly forecast entry exists. */
function intensityAt(region, hourStart) {
  const target = hourStart.toISOString();
  const entry = (region.hourlyIntensity ?? []).find(
    (h) => h && new Date(h.hourISO).toISOString() === target,
  );
  if (entry && isFiniteNumber(entry.gPerKwh) && entry.gPerKwh >= 0) {
    return entry.gPerKwh;
  }
  return region.intensityNow;
}

export const handler = async (event = {}) => {
  const { workload, regions, defaultRegion, nowISO } = event ?? {};

  // ---- validate workload -------------------------------------------------
  if (!workload || typeof workload !== 'object') {
    return badInput('workload is required.');
  }
  if (typeof workload.name !== 'string' || workload.name.trim() === '') {
    return badInput('workload.name must be a non-empty string.');
  }
  if (workload.class !== 'urgent' && workload.class !== 'deferrable') {
    return badInput('workload.class must be "urgent" or "deferrable".');
  }
  if (!isFiniteNumber(workload.durationHours) || workload.durationHours <= 0) {
    return badInput('workload.durationHours must be a number greater than 0.');
  }
  const deadline = new Date(workload.deadlineISO);
  if (
    typeof workload.deadlineISO !== 'string' ||
    Number.isNaN(deadline.getTime())
  ) {
    return badInput('workload.deadlineISO must be a valid ISO 8601 date-time.');
  }

  // ---- validate regions --------------------------------------------------
  if (!Array.isArray(regions) || regions.length === 0) {
    return badInput('regions must be a non-empty array.');
  }
  for (const region of regions) {
    if (!region || typeof region.id !== 'string' || region.id.trim() === '') {
      return badInput('every region needs a non-empty string id.');
    }
    if (!isFiniteNumber(region.pricePerHour) || region.pricePerHour < 0) {
      return badInput(`region ${region.id}: pricePerHour must be >= 0.`);
    }
    if (!isFiniteNumber(region.intensityNow) || region.intensityNow < 0) {
      return badInput(`region ${region.id}: intensityNow must be >= 0.`);
    }
  }

  // ---- "now" and the allowed regions --------------------------------------
  const now = nowISO ? new Date(nowISO) : new Date();
  if (Number.isNaN(now.getTime())) {
    return badInput('nowISO must be a valid ISO 8601 date-time.');
  }
  const nowHour = toHourStart(now);
  const duration = workload.durationHours;
  const energyKwh = duration * KWH_PER_COMPUTE_HOUR;

  // regionPreference restricts the candidate set; otherwise all regions
  // are allowed. defaultRegion is the fallback named in the event and is
  // only used to keep the response meaningful if a preference names a
  // region that is not in the list (that is an input error instead).
  let allowed = regions;
  if (workload.regionPreference) {
    allowed = regions.filter((r) => r.id === workload.regionPreference);
    if (allowed.length === 0) {
      return badInput(
        `workload.regionPreference "${workload.regionPreference}" does not match any supplied region.`,
      );
    }
  }
  if (defaultRegion && !regions.some((r) => r.id === defaultRegion)) {
    return badInput(`defaultRegion "${defaultRegion}" is not in regions.`);
  }

  // ---- baseline: running NOW in the cleanest allowed region --------------
  const cleanestNow = [...allowed].sort(
    (a, b) => a.intensityNow - b.intensityNow,
  )[0];
  const costNowUSD = round(duration * cleanestNow.pricePerHour, 4);
  const co2NowGrams = round(energyKwh * cleanestNow.intensityNow, 2);

  // ---- urgent: run now, no optimisation ----------------------------------
  if (workload.class === 'urgent') {
    const start = nowHour;
    const end = addHours(start, duration);
    return {
      decision: 'run-now',
      window: {
        region: cleanestNow.id,
        startISO: start.toISOString(),
        endISO: end.toISOString(),
      },
      greenScore: null, // no candidate set was ranked; it runs immediately
      costNowUSD,
      costScheduledUSD: costNowUSD,
      co2NowGrams,
      co2ScheduledGrams: co2NowGrams,
      moneySavedUSD: 0,
      co2AvoidedGrams: 0,
      candidatesConsidered: 0,
    };
  }

  // ---- deferrable: deadline must leave room for the workload -------------
  const latestStart = new Date(deadline.getTime() - duration * MS_PER_HOUR);
  if (latestStart < nowHour) {
    return badInput(
      'deadline is too soon: a deferrable workload needs deadline >= now + durationHours. ' +
        `Earliest finish would be ${addHours(nowHour, duration).toISOString()}, ` +
        `deadline is ${deadline.toISOString()}.`,
    );
  }

  // ---- build every candidate window --------------------------------------
  const candidates = [];
  for (
    let start = new Date(nowHour);
    start <= latestStart;
    start = addHours(start, 1)
  ) {
    for (const region of allowed) {
      const intensity = intensityAt(region, start);
      candidates.push({
        region: region.id,
        startISO: start.toISOString(),
        endISO: addHours(start, duration).toISOString(),
        costUSD: duration * region.pricePerHour,
        co2Grams: energyKwh * intensity,
      });
    }
  }

  if (candidates.length === 0) {
    return badInput('no candidate windows exist before the deadline.');
  }

  // ---- score every window against running NOW (the baseline above) ------
  // The score is the improvement over running now, not a ranking against
  // the other candidates: a window that saves nothing scores 0, never 100.
  const clamp01 = (x) => Math.min(1, Math.max(0, x));
  for (const c of candidates) {
    const costScore = costNowUSD > 0 ? clamp01((costNowUSD - c.costUSD) / costNowUSD) : 0;
    const carbonScore = co2NowGrams > 0 ? clamp01((co2NowGrams - c.co2Grams) / co2NowGrams) : 0;
    c.costScore = Math.round(costScore * 100);
    c.carbonScore = Math.round(carbonScore * 100);
    c.greenScore = Math.round(100 * (0.5 * costScore + 0.5 * carbonScore));
  }

  // ---- pick the winner: max Green Score, then lower cost, then lower CO2, then earlier ---
  candidates.sort(
    (a, b) =>
      b.greenScore - a.greenScore ||
      a.costUSD - b.costUSD ||
      a.co2Grams - b.co2Grams ||
      new Date(a.startISO) - new Date(b.startISO),
  );
  const best = candidates[0];

  return {
    decision: 'scheduled',
    window: {
      region: best.region,
      startISO: best.startISO,
      endISO: best.endISO,
    },
    greenScore: best.greenScore,
    costNowUSD,
    costScheduledUSD: round(best.costUSD, 4),
    co2NowGrams,
    co2ScheduledGrams: round(best.co2Grams, 2),
    moneySavedUSD: round(costNowUSD - best.costUSD, 4),
    co2AvoidedGrams: round(co2NowGrams - best.co2Grams, 2),
    candidatesConsidered: candidates.length,
  };
};

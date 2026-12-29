// CarbonShift backtest (M6) — simulate a deferrable job on each of the
// past N nights using HISTORICAL NESO intensity, and report what the engine
// would have saved vs running at 18:00, plus the deadline-miss rate.
// Modelled on GreenShift (729 nights backtested, % saved, 0 misses, CI
// reported) per the market research §2/§6.
//
// REAL DATA ONLY: intensities come from the NESO Carbon Intensity API
// history endpoint (free, no key). No invented curves anywhere in this
// file. `fetchHistorical` is injectable so tests use stubbed curves and
// never touch the network.

import { scheduleWorkload, round2, ENERGY_KWH_PER_COMPUTE_HOUR } from "./engine.mjs";

export const MAX_BACKTEST_NIGHTS = 30;

const NESO_HISTORY_URL = (dateStr) => {
  // NOTE: /intensity/{date} returns a SINGLE half-hour slot (the last one
  // of that date), not the day — the range form /intensity/{from}/{to} is
  // what returns the full day's half-hourly actuals. Verified live
  // 2026-12-29: /intensity/2026-12-28 returned 1 slot, the range form
  // returned 49 slots covering 2026-12-28 00:00–23:30.
  const next = new Date(`${dateStr}T00:00:00.000Z`);
  next.setUTCDate(next.getUTCDate() + 1);
  return `https://api.carbonintensity.org.uk/intensity/${dateStr}T00:00Z/${next.toISOString().slice(0, 10)}T00:00Z`;
};
const FETCH_TIMEOUT_MS = 8000;

function dateStrOf(date) {
  const d = date instanceof Date ? date : new Date(date);
  if (Number.isNaN(d.getTime())) throw new Error(`Invalid date: ${date}`);
  return d.toISOString().slice(0, 10);
}

// Aggregate half-hourly NESO slots to an hourly curve keyed by hour-start
// ISO. Each slot contributes its actual intensity, falling back to forecast
// when actual is not published for that slot.
export function aggregateHourlyCurve(slots) {
  const buckets = {};
  for (const slot of Array.isArray(slots) ? slots : []) {
    const v = slot?.intensity?.actual ?? slot?.intensity?.forecast;
    if (typeof v !== "number" || !slot.from) continue;
    const hour = new Date(slot.from);
    hour.setUTCMinutes(0, 0, 0);
    const key = hour.toISOString();
    buckets[key] = buckets[key] || [];
    buckets[key].push(v);
  }
  const curve = {};
  for (const [key, vals] of Object.entries(buckets)) {
    curve[key] = Math.round(vals.reduce((a, b) => a + b, 0) / vals.length);
  }
  return curve;
}

// Normalise whatever a fetchHistorical implementation returns into an
// hourly curve {hourISO: intensity}:
//   - { curve }            -> the curve
//   - { data: [...] }      -> NESO-shaped slots, aggregated hourly
//   - [...]                -> NESO-shaped slots, aggregated hourly
//   - { hourISO: number }  -> used as-is
export function normalizeHistoricalCurve(result) {
  if (!result) return {};
  if (Array.isArray(result)) return aggregateHourlyCurve(result);
  if (result.curve && typeof result.curve === "object") return result.curve;
  if (Array.isArray(result.data)) return aggregateHourlyCurve(result.data);
  const keys = Object.keys(result);
  if (keys.length > 0 && keys.every((k) => typeof result[k] === "number")) return result;
  return {};
}

// Historical NESO intensity for one calendar date (YYYY-MM-DD, or a Date).
// GET https://api.carbonintensity.org.uk/intensity/{date} returns the day's
// half-hourly ACTUAL intensities. Returns { date, curve } with the curve
// aggregated to hourly values keyed by hour-start ISO.
export async function fetchUkHistorical(date) {
  const dateStr = dateStrOf(date);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  let res;
  try {
    res = await fetch(NESO_HISTORY_URL(dateStr), {
      headers: { Accept: "application/json" },
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timer);
  }
  if (!res.ok) throw new Error(`UK Carbon Intensity history API returned HTTP ${res.status} for ${dateStr}`);
  const json = await res.json();
  const curve = aggregateHourlyCurve(Array.isArray(json?.data) ? json.data : []);
  if (Object.keys(curve).length === 0) {
    throw new Error(`UK Carbon Intensity history API returned no intensity values for ${dateStr}`);
  }
  return { date: dateStr, curve };
}

function mean(vals) {
  return vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : 0;
}

function median(vals) {
  if (!vals.length) return 0;
  const s = [...vals].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

function ci95(vals) {
  if (!vals.length) return { low: 0, high: 0 };
  const m = mean(vals);
  if (vals.length === 1) return { low: round2(m), high: round2(m) };
  const sd = Math.sqrt(vals.reduce((a, v) => a + (v - m) ** 2, 0) / (vals.length - 1));
  const half = 1.96 * sd / Math.sqrt(vals.length);
  return { low: round2(Math.max(0, m - half)), high: round2(Math.min(100, m + half)) };
}

// Simulate a deferrable job on each of the past `nights` nights.
// Each night the job becomes available at 18:00 UTC and must finish by
// 08:00 UTC the next morning; the engine picks the best window in that
// range (pinned to `region` via strict flexibility) vs running at 18:00.
//
// savedPct for a night = the Green-Score-style average of the money saved
// % and the CO2 avoided % vs running at 18:00 (the same 50/50 blend as
// scoreVsBaseline). savedPctMean / savedPctMedian / savedCi95 are computed
// over feasible nights only; misses are reported separately via
// misses / missRate and in details[] (feasible: false, with the reason).
//
// `fetchHistorical(dateStr)` is injectable (tests pass stubbed curves);
// it defaults to fetchUkHistorical. Nights are capped at 30.
export async function runBacktest({
  nights = MAX_BACKTEST_NIGHTS,
  region = "eu-west-2",
  durationHours = 1,
  instanceType = "t3.medium",
  computeUnits = 1,
  fetchHistorical = fetchUkHistorical,
  now = new Date(),
  priceTable,
} = {}) {
  const capped = Math.min(Math.max(1, Math.floor(nights) || MAX_BACKTEST_NIGHTS), MAX_BACKTEST_NIGHTS);
  const details = [];
  let misses = 0;

  for (let i = capped; i >= 1; i--) {
    const nightDate = new Date(now);
    nightDate.setUTCHours(0, 0, 0, 0);
    nightDate.setUTCDate(nightDate.getUTCDate() - i);
    const available = new Date(nightDate);
    available.setUTCHours(18, 0, 0, 0);
    const deadline = new Date(nightDate);
    deadline.setUTCDate(deadline.getUTCDate() + 1);
    deadline.setUTCHours(8, 0, 0, 0);
    const night = dateStrOf(nightDate);

    const detail = {
      night,
      availableISO: available.toISOString(),
      deadlineISO: deadline.toISOString(),
      region,
      feasible: false,
      chosenStart: null,
      moneySaved: 0,
      co2AvoidedG: 0,
      moneySavedPct: 0,
      co2SavedPct: 0,
      savedPct: 0,
      reason: null,
    };
    try {
      // The 18:00–08:00 window spans two calendar dates, so both days of
      // history are needed (hours 00:00–07:59 belong to the next date).
      const [today, tomorrow] = await Promise.all([
        fetchHistorical(night),
        fetchHistorical(dateStrOf(deadline)),
      ]);
      const curve = { ...normalizeHistoricalCurve(today), ...normalizeHistoricalCurve(tomorrow) };
      if (Object.keys(curve).length === 0) throw new Error(`No historical intensity data for ${night}`);
      const hour18 = new Date(available);
      hour18.setUTCMinutes(0, 0, 0);
      const overrides = {
        [region]: {
          source: "historical-uk",
          fetchedAt: available.toISOString(),
          current: curve[hour18.toISOString()] ?? null,
          curve,
        },
      };
      if (typeof overrides[region].current !== "number") {
        throw new Error(`No historical intensity at 18:00 for ${night}`);
      }
      const workload = {
        name: "Backtest job",
        type: "batch",
        class: "deferrable",
        durationHours,
        deadline: deadline.toISOString(),
        computeUnits,
        instanceType,
        regionPreference: region,
        flexibility: "strict",
      };
      const result = scheduleWorkload(workload, {
        now: available,
        overrides,
        defaultRegion: region,
        priceTable,
      });
      const moneySavedPct = result.costNow > 0 ? round2((result.moneySaved / result.costNow) * 100) : 0;
      const co2SavedPct = result.co2NowG > 0 ? round2((result.co2AvoidedG / result.co2NowG) * 100) : 0;
      Object.assign(detail, {
        feasible: true,
        chosenStart: result.startISO,
        moneySaved: result.moneySaved,
        co2AvoidedG: result.co2AvoidedG,
        moneySavedPct,
        co2SavedPct,
        savedPct: round2(0.5 * moneySavedPct + 0.5 * co2SavedPct),
      });
    } catch (err) {
      misses += 1;
      detail.reason = err.message;
    }
    details.push(detail);
  }

  const feasible = details.filter((d) => d.feasible);
  const savedPcts = feasible.map((d) => d.savedPct);
  const savedMoneyPcts = feasible.map((d) => d.moneySavedPct);
  const savedCo2Pcts = feasible.map((d) => d.co2SavedPct);
  return {
    nights: capped,
    simulated: details.length,
    feasible: feasible.length,
    savedPctMean: round2(mean(savedPcts)),
    savedPctMedian: round2(median(savedPcts)),
    savedMoneyPctMean: round2(mean(savedMoneyPcts)),
    savedCo2PctMean: round2(mean(savedCo2Pcts)),
    misses,
    missRate: Math.round((misses / capped) * 10000) / 10000,
    savedCi95: ci95(savedPcts),
    details,
  };
}

// Keep the energy constant import used (documents the CO2 formula basis).
export const BACKTEST_KWH_PER_COMPUTE_HOUR = ENERGY_KWH_PER_COMPUTE_HOUR;

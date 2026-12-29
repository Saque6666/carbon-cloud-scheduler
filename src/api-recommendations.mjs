// CarbonShift recommendation API handlers (M5) — exported async functions
// the coordinator wires to routes. They use readCollection/writeCollection
// and the engine; they do NOT import server.mjs (no route wiring here).
//
// Endpoint contract (for the coordinator):
//   GET  /api/recommendations
//     -> listRecommendations(userId)
//     -> { recommendations: [recommendation, ...] } sorted by moneySaved desc.
//        Each entry is buildRecommendation() merged with the workload's
//        stored recommendation status (workload.recommendation). A snoozed
//        recommendation whose snoozedUntil has passed reverts to "proposed".
//        Workloads with no feasible window are omitted. Read-only: nothing
//        is persisted by listing.
//   POST /api/recommendations/:workloadId/:action   (action = accept|dismiss|snooze)
//     -> recommendationAction(userId, workloadId, action, { until?, ... })
//     -> { workload } — the updated workload doc.
//        accept: schedules the workload via scheduleWorkload and persists
//        exactly the fields the schedule flow persists (scheduledWindow,
//        baselineRegion, greenScore, costScore, carbonScore, costNow,
//        costScheduled, co2NowG, co2ScheduledG, moneySaved, co2AvoidedG,
//        status "scheduled", history entry), and marks the stored
//        recommendation "accepted".
//        dismiss/snooze: persists workload.recommendation only. Snooze
//        requires opts.until (a future date).
//   POST /api/workloads/:id/record-actual
//     -> recordActual(userId, workloadId)
//     -> { workload } — the updated workload doc, with actualCost,
//        actualCo2G and actualVsForecast { costDiff, co2Diff, note }.
//        UK only: actual intensity comes from the NESO history endpoint
//        (via backtest.mjs). France has no published CO2 history, so for a
//        Paris window actual is "unavailable" with that reason — never
//        invented.
//
// Optional `opts` (test seam / coordinator overrides; all optional):
//   { now, defaultRegion, priceTable, intensities, overrides,
//     fetchHistorical } — when `intensities`/`overrides` are supplied no
//   live network call is made; when `fetchHistorical` is supplied
//   recordActual uses it instead of the NESO endpoint.

import { readCollection, writeCollection } from "./store.mjs";
import { getIntensities, overridesFromIntensities } from "./carbon.mjs";
import { candidateWindows, scheduleWorkload, costOfRun, round2, REGIONS } from "./engine.mjs";
import { buildRecommendation, recommendationAction as pureRecommendationAction } from "./recommendations.mjs";
import { fetchUkHistorical, normalizeHistoricalCurve } from "./backtest.mjs";

async function getOwnWorkload(userId, workloadId) {
  const workloads = await readCollection("workloads");
  const workload = workloads[workloadId];
  if (!workload || workload.userId !== userId) throw new Error("Workload not found");
  return { workloads, workload };
}

async function getDefaultRegion(userId, opts = {}) {
  if (opts.defaultRegion) return opts.defaultRegion;
  try {
    const users = await readCollection("users");
    return users[userId]?.defaultRegion || "eu-west-2";
  } catch {
    return "eu-west-2";
  }
}

async function getLive(opts = {}) {
  if (opts.overrides) return { intensities: opts.intensities || null, overrides: opts.overrides };
  const intensities = opts.intensities || (await getIntensities());
  return { intensities, overrides: overridesFromIntensities(intensities) };
}

function storedRecommendation(workload, now) {
  const stored = workload.recommendation || {};
  return {
    workloadId: workload.id,
    status: stored.status || "proposed",
    statusHistory: stored.statusHistory || [
      { at: workload.createdAt || now.toISOString(), action: "proposed", note: "Recommendation proposed" },
    ],
    snoozedUntil: stored.snoozedUntil || null,
  };
}

async function persistRecommendation(workloads, workload, recState) {
  workload.recommendation = {
    status: recState.status,
    statusHistory: recState.statusHistory,
    snoozedUntil: recState.snoozedUntil || null,
  };
  workloads[workload.id] = workload;
  await writeCollection("workloads", workloads);
  return workload;
}

function pushHistory(workload, action, detail, now) {
  workload.history = workload.history || [];
  workload.history.push({ at: (now || new Date()).toISOString(), action, detail });
}

// List recommendations for the user's deferrable workloads, best saving
// first. Read-only.
export async function listRecommendations(userId, opts = {}) {
  const now = opts.now ? new Date(opts.now) : new Date();
  const workloads = await readCollection("workloads");
  const mine = Object.values(workloads)
    .filter((w) => w.userId === userId && w.class === "deferrable")
    .sort((a, b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0));
  if (mine.length === 0) return [];
  const defaultRegion = await getDefaultRegion(userId, opts);
  const { overrides } = await getLive(opts);
  const recommendations = [];
  for (const workload of mine) {
    let windows;
    try {
      windows = candidateWindows(workload, {
        now,
        overrides,
        defaultRegion,
        priceTable: opts.priceTable,
      });
    } catch {
      continue; // strict pinned region with no live data/price: no card
    }
    if (!windows || windows.length === 0) continue;
    const best = windows[0];
    const rec = buildRecommendation(workload, windows, windows.baseline, {
      now,
      fetchedAt: overrides[best.region]?.fetchedAt,
      hasCurve: Boolean(overrides[best.region]?.curve),
      overrides,
    });
    const stored = storedRecommendation(workload, now);
    // A snooze that has expired reverts to proposed.
    let status = stored.status;
    if (status === "snoozed" && stored.snoozedUntil && new Date(stored.snoozedUntil).getTime() <= now.getTime()) {
      status = "proposed";
    }
    rec.status = status;
    rec.statusHistory = stored.statusHistory;
    rec.snoozedUntil = status === "snoozed" ? stored.snoozedUntil : null;
    recommendations.push(rec);
  }
  recommendations.sort((a, b) => b.moneySaved - a.moneySaved);
  return recommendations;
}

// Accept / dismiss / snooze a recommendation. Accept schedules the
// workload; dismiss/snooze only update the stored recommendation state.
export async function recommendationActionHandler(userId, workloadId, action, opts = {}) {
  const now = opts.now ? new Date(opts.now) : new Date();
  const { workloads, workload } = await getOwnWorkload(userId, workloadId);
  if (workload.class !== "deferrable") {
    throw new Error("Recommendations exist only for deferrable workloads");
  }
  const current = storedRecommendation(workload, now);
  // Validate the transition BEFORE doing any scheduling work.
  const next = pureRecommendationAction(current, action, { until: opts.until, note: opts.note, now });
  if (action === "accept") {
    const defaultRegion = await getDefaultRegion(userId, opts);
    const { intensities, overrides } = await getLive(opts);
    const result = scheduleWorkload(workload, {
      now,
      overrides,
      defaultRegion,
      priceTable: opts.priceTable,
    });
    // Persist exactly the fields the schedule flow persists.
    workload.baselineRegion = result.baselineRegion;
    workload.scheduledWindow = { region: result.region, startISO: result.startISO, endISO: result.endISO };
    workload.greenScore = result.greenScore;
    workload.costScore = result.costScore;
    workload.carbonScore = result.carbonScore;
    workload.costNow = result.costNow;
    workload.co2NowG = result.co2NowG;
    workload.costScheduled = result.costScheduled;
    workload.co2ScheduledG = result.co2ScheduledG;
    workload.moneySaved = result.moneySaved;
    workload.co2AvoidedG = result.co2AvoidedG;
    workload.status = "scheduled";
    workload.carbonSource = intensities?.values?.[result.region]?.source || workload.carbonSource || "unavailable";
    pushHistory(
      workload,
      "scheduled",
      `Scheduled in ${REGIONS[result.region]?.label || result.region} from ${result.startISO} to ${result.endISO} · Green Score ${result.greenScore} · saved $${result.moneySaved.toFixed(2)} and ${result.co2AvoidedG} g CO₂ vs running now`,
      now
    );
    await persistRecommendation(workloads, workload, next);
    return workload;
  }
  await persistRecommendation(workloads, workload, next);
  return workload;
}

// Alias matching the task's naming (recommendationAction is also the pure
// state-machine export in recommendations.mjs; this handler is the
// persistence + scheduling layer).
export { recommendationActionHandler as recommendationAction };

// Record actual vs forecast for a completed workload. UK (eu-west-2) uses
// real NESO history; France (eu-west-3) has no published CO2 history, so
// actual is recorded as unavailable with that reason — never invented.
export async function recordActual(userId, workloadId, opts = {}) {
  const { workloads, workload } = await getOwnWorkload(userId, workloadId);
  if (workload.status !== "completed") {
    throw new Error("Only a completed workload can have actuals recorded");
  }
  if (!workload.scheduledWindow?.startISO) {
    throw new Error("Workload has no scheduled window to verify against");
  }
  const region = workload.scheduledWindow.region;
  const start = new Date(workload.scheduledWindow.startISO);
  const hour = new Date(start);
  hour.setUTCMinutes(0, 0, 0);
  const duration = workload.durationHours;
  const units = workload.computeUnits || 1;
  const instanceType = workload.instanceType || "t3.medium";

  if (region !== "eu-west-2") {
    const reason =
      region === "eu-west-3"
        ? "France has no published CO2 history — RTE publishes live CO2 rates only, with no historical CO2 series, so an actual cannot be verified for a Paris window"
        : `No published CO2 history is available for ${region}, so an actual cannot be verified for this window`;
    workload.actualCost = null;
    workload.actualCo2G = null;
    workload.actualVsForecast = { costDiff: null, co2Diff: null, note: `Actual unavailable: ${reason}` };
    workload.actual = { available: false, reason };
    workloads[workload.id] = workload;
    await writeCollection("workloads", workloads);
    return workload;
  }

  const fetchHistorical = opts.fetchHistorical || fetchUkHistorical;
  const dateStr = hour.toISOString().slice(0, 10);
  const historical = await fetchHistorical(dateStr);
  const curve = normalizeHistoricalCurve(historical);
  const intensity = curve[hour.toISOString()];
  if (typeof intensity !== "number") {
    throw new Error(`Historical intensity unavailable for ${hour.toISOString()} — NESO history has no value for that hour`);
  }
  const actualCo2G = round2(duration * units * 0.4 * intensity);
  const actualCost = costOfRun(region, duration, units, instanceType, opts.priceTable);
  const costDiff = workload.costScheduled != null ? round2(actualCost - workload.costScheduled) : null;
  const co2Diff = workload.co2ScheduledG != null ? round2(actualCo2G - workload.co2ScheduledG) : null;
  workload.actualCost = actualCost;
  workload.actualCo2G = actualCo2G;
  workload.actualVsForecast = {
    costDiff,
    co2Diff,
    note: `Actual ${actualCo2G} g CO₂ at ${intensity} gCO₂/kWh (NESO history) vs forecast ${workload.co2ScheduledG ?? "unknown"} g; actual $${actualCost.toFixed(2)} vs forecast $${(workload.costScheduled ?? 0).toFixed(2)}`,
  };
  workload.actual = { available: true, intensity, source: "historical-uk", hourISO: hour.toISOString() };
  workloads[workload.id] = workload;
  await writeCollection("workloads", workloads);
  return workload;
}

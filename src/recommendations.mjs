// CarbonShift recommendation cards (M5) — pure functions, no I/O.
// Modelled on CloudZero Optimize / Kubecost Savings: a recommendation card
// shows what, current vs proposed, $ saved and kgCO2e saved SEPARATELY
// (never conflated), confidence, owner, Accept / Dismiss / Snooze, and a
// status history — plus, per Google's VCC model, the forecast curve with
// the chosen slot highlighted, the deadline, and the fallback.
//
// Savings basis is location-based average grid intensity. Marginal
// emissions are NOT claimed: WattTime's marginal signal requires a paid
// plan, and this is stated on every recommendation (see marginalNote).

import { round2, ENERGY_KWH_PER_COMPUTE_HOUR } from "./engine.mjs";

export const SAVINGS_BASIS = "location-based average grid intensity";
export const MARGINAL_NOTE =
  "Marginal-emissions saving not available — WattTime marginal signal requires a paid plan";
export const FALLBACK =
  "Run now in the lowest-carbon live region if the forecast fails";

const CONFIDENCE_STALE_MS = 15 * 60_000;

function isoNow(now) {
  return (now instanceof Date ? now : new Date(now || Date.now())).toISOString();
}

// Build a recommendation from the engine's candidate windows.
// `windows` is the (best-first sorted) array from candidateWindows();
// `baseline` is the run-now baseline (windows.baseline when omitted).
// `opts`: { now, fetchedAt, hasCurve, overrides } — used only for
// confidence: high when the chosen slot sits on the 48h forecast curve,
// medium when only a flat current value backs it, low when the live data
// behind it is older than 15 minutes.
export function buildRecommendation(workload, windows, baseline, opts = {}) {
  if (!Array.isArray(windows) || windows.length === 0) {
    throw new Error("No feasible scheduling window — cannot build a recommendation");
  }
  const chosen = windows[0];
  const base = baseline || windows.baseline;
  if (!base) throw new Error("A run-now baseline is required to build a recommendation");
  const duration = workload.durationHours;
  const units = workload.computeUnits || 1;
  const instanceType = workload.instanceType || "t3.medium";

  const moneySaved = round2(Math.max(0, base.cost - chosen.cost));
  const co2AvoidedG = round2(Math.max(0, base.co2 - chosen.co2G));
  const moneySavedPct = base.cost > 0 ? round2((moneySaved / base.cost) * 100) : 0;
  const co2AvoidedPct = base.co2 > 0 ? round2((co2AvoidedG / base.co2) * 100) : 0;

  // Forecast curve for the chosen region, with the chosen slot flagged —
  // the curve is the evidence for the choice, not just the score.
  const regionWindows = windows
    .filter((w) => w.region === chosen.region)
    .sort((a, b) => new Date(a.startISO) - new Date(b.startISO));
  const curve = regionWindows.map((w) => ({
    hourISO: w.startISO,
    intensity: round2(w.co2G / (duration * units * ENERGY_KWH_PER_COMPUTE_HOUR)),
    pricePerHour: round2(w.cost / (duration * units)),
    cost: w.cost,
    co2G: w.co2G,
    chosen: w.startISO === chosen.startISO,
  }));

  // Confidence (M5): stale live data beats everything else.
  const now = opts.now ? new Date(opts.now) : new Date();
  const fetchedAtRaw = opts.fetchedAt || opts.overrides?.[chosen.region]?.fetchedAt || null;
  const fetchedAt = fetchedAtRaw ? new Date(fetchedAtRaw) : null;
  const hasCurve =
    opts.hasCurve !== undefined
      ? opts.hasCurve
      : Boolean(opts.overrides?.[chosen.region]?.curve) ||
        new Set(curve.map((c) => c.intensity)).size > 1;
  let confidence;
  if (fetchedAt && !Number.isNaN(fetchedAt.getTime()) && now.getTime() - fetchedAt.getTime() > CONFIDENCE_STALE_MS) {
    confidence = "low";
  } else if (hasCurve) {
    confidence = "high";
  } else {
    confidence = "medium";
  }

  return {
    workloadId: workload.id || null,
    workloadName: workload.name || null,
    window: { region: chosen.region, startISO: chosen.startISO, endISO: chosen.endISO },
    chosenStart: chosen.startISO,
    curve,
    moneySaved,
    moneySavedPct,
    co2AvoidedG,
    co2AvoidedKg: round2(co2AvoidedG / 1000),
    co2AvoidedPct,
    costNow: base.cost,
    co2NowG: base.co2,
    costScheduled: chosen.cost,
    co2ScheduledG: chosen.co2G,
    greenScore: chosen.greenScore ?? null,
    costScore: chosen.costScore ?? null,
    carbonScore: chosen.carbonScore ?? null,
    baselineRegion: base.region,
    instanceType,
    durationHours: duration,
    computeUnits: units,
    savingsBasis: SAVINGS_BASIS,
    marginalNote: MARGINAL_NOTE,
    deadline: workload.deadline || null,
    fallback: FALLBACK,
    confidence,
    owner: workload.team || workload.owner || workload.department || "Unassigned",
    status: "proposed",
    statusHistory: [
      {
        at: isoNow(now),
        action: "proposed",
        note: `Proposed window in ${chosen.region} from ${chosen.startISO} — saves $${moneySaved.toFixed(2)} and ${co2AvoidedG} g CO₂ vs running now`,
      },
    ],
    snoozedUntil: null,
  };
}

const NEXT_STATUS = { accept: "accepted", dismiss: "dismissed", snooze: "snoozed" };

// Recommendation state machine. Returns a NEW recommendation object;
// the input is never mutated. Accept is only valid from proposed/snoozed;
// dismiss and snooze are only valid from proposed/snoozed; anything else
// throws. Snooze requires a future `until` date.
export function recommendationAction(rec, action, { until, note, now } = {}) {
  if (!NEXT_STATUS[action]) throw new Error(`Invalid recommendation action: ${action}`);
  const current = rec?.status || "proposed";
  if (!["proposed", "snoozed"].includes(current)) {
    throw new Error(`Cannot ${action} a recommendation in status "${current}"`);
  }
  const at = isoNow(now);
  let snoozedUntil = rec?.snoozedUntil || null;
  let actionNote = note;
  if (action === "snooze") {
    if (!until) throw new Error("Snooze requires an until date");
    const untilDate = new Date(until);
    if (Number.isNaN(untilDate.getTime())) throw new Error("Snooze until date is invalid");
    if (untilDate.getTime() <= new Date(at).getTime()) {
      throw new Error("Snooze until must be in the future");
    }
    snoozedUntil = untilDate.toISOString();
    actionNote = actionNote || `Snoozed until ${snoozedUntil}`;
  } else if (action === "accept") {
    snoozedUntil = null;
    actionNote = actionNote || "Recommendation accepted — workload scheduled";
  } else {
    snoozedUntil = null;
    actionNote = actionNote || "Recommendation dismissed";
  }
  return {
    ...rec,
    status: NEXT_STATUS[action],
    snoozedUntil,
    statusHistory: [
      ...(rec?.statusHistory || []),
      { at, action, note: actionNote },
    ],
  };
}

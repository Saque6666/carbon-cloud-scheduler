// CarbonShift recommendations + flexibility + recordActual tests.
// node:test + node:assert only. Live data is simulated with explicit
// fixtures (a UK forecast curve + flat live readings); the API handlers
// are exercised against an isolated temp data dir (CARBONSHIFT_DATA_DIR),
// never real local data, and with injected intensities — no network.

import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "carbonshift-rec-test-"));
process.env.CARBONSHIFT_DATA_DIR = tmpDir;

import { setPriceTable, candidateWindows, scheduleWorkload, dryRunSchedule, validateWorkload } from "../src/engine.mjs";
import { buildRecommendation, recommendationAction } from "../src/recommendations.mjs";
import { writeCollection } from "../src/store.mjs";
import { listRecommendations, recommendationAction as apiRecommendationAction, recordActual } from "../src/api-recommendations.mjs";

after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

const TEST_PRICES = {
  source: "test-fixture",
  fetchedAt: "2027-01-01T00:00:00.000Z",
  instanceTypes: { "t3.medium": { vcpus: 2, memoryGiB: 4 } },
  prices: {
    "t3.medium": {
      "ap-south-1": 0.10, "eu-west-1": 0.10, "us-east-1": 0.05,
      "eu-west-2": 0.10, "ap-southeast-1": 0.12, "eu-west-3": 0.10,
    },
  },
};
setPriceTable(TEST_PRICES);

function ukCurve() {
  const curve = {};
  const start = new Date("2027-01-05T00:00:00Z");
  for (let h = 0; h < 72; h++) {
    const d = new Date(start.getTime() + h * 3600_000);
    const hh = d.getUTCHours();
    curve[d.toISOString()] = hh >= 12 && hh <= 15 ? 100 : hh >= 19 && hh <= 21 ? 400 : hh >= 6 && hh <= 8 ? 300 : 250;
  }
  return curve;
}

const FULL_OVERRIDES = {
  "eu-west-2": { source: "live-uk", fetchedAt: "2027-01-05T19:00:00Z", current: 400, curve: ukCurve() },
  "us-east-1": { source: "live-electricitymaps", fetchedAt: "2027-01-05T19:00:00Z", current: 380 },
  "ap-southeast-1": { source: "live-electricitymaps", fetchedAt: "2027-01-05T19:00:00Z", current: 430 },
  "eu-west-1": { source: "live-electricitymaps", fetchedAt: "2027-01-05T19:00:00Z", current: 210 },
  "ap-south-1": { source: "live-electricitymaps", fetchedAt: "2027-01-05T19:00:00Z", current: 620 },
};

const NOW = new Date("2027-01-05T19:00:00Z");

function deferrable(over = {}) {
  return {
    id: "wl-1", name: "Nightly database backup", type: "backup", class: "deferrable",
    durationHours: 3, deadline: new Date("2027-01-06T19:00:00Z").toISOString(),
    computeUnits: 1, instanceType: "t3.medium", regionPreference: "any", team: "Platform", ...over,
  };
}

function windowsFor(workload, overrides = FULL_OVERRIDES) {
  const wins = candidateWindows(workload, { now: NOW, overrides, defaultRegion: "ap-southeast-1" });
  assert.ok(wins.length > 0, "fixture must yield windows");
  return wins;
}

// --- buildRecommendation ---------------------------------------------------

test("recommendation build: curve contains the chosen slot flagged; $ and kgCO2e saved are separate fields", () => {
  const w = deferrable();
  const wins = windowsFor(w);
  const rec = buildRecommendation(w, wins, wins.baseline, {
    now: NOW, fetchedAt: "2027-01-05T19:00:00Z", hasCurve: true,
  });
  assert.equal(rec.workloadId, "wl-1");
  assert.equal(rec.window.region, "eu-west-2");
  assert.equal(rec.chosenStart, "2027-01-06T12:00:00.000Z");
  assert.equal(rec.moneySaved, 0.06);
  assert.equal(rec.co2AvoidedG, 396);
  assert.equal(rec.co2AvoidedKg, 0.4); // 396 g = 0.396 kg, rounded to 2dp
  assert.notEqual(rec.moneySaved, rec.co2AvoidedKg);
  assert.equal(rec.savingsBasis, "location-based average grid intensity");
  assert.match(rec.marginalNote, /WattTime marginal signal requires a paid plan/);
  assert.match(rec.fallback, /Run now in the lowest-carbon live region/);
  assert.equal(rec.deadline, w.deadline);
  assert.equal(rec.owner, "Platform");
  assert.equal(rec.status, "proposed");
  assert.equal(rec.statusHistory.length, 1);
  assert.equal(rec.statusHistory[0].action, "proposed");
  assert.equal(rec.confidence, "high");
  // Curve: one entry per hour in the chosen region, chosen slot flagged.
  assert.ok(rec.curve.length > 1);
  assert.ok(rec.curve.every((c) => typeof c.intensity === "number" && typeof c.pricePerHour === "number"));
  const chosen = rec.curve.filter((c) => c.chosen);
  assert.equal(chosen.length, 1);
  assert.equal(chosen[0].hourISO, "2027-01-06T12:00:00.000Z");
  assert.equal(chosen[0].intensity, 100);
});

test("recommendation build: owner defaults to Unassigned; confidence medium on flat data, low on stale data", () => {
  const w = deferrable({ team: undefined, owner: undefined });
  delete w.team;
  const wins = windowsFor(w);
  const flat = buildRecommendation(w, wins, wins.baseline, { now: NOW, hasCurve: false });
  assert.equal(flat.owner, "Unassigned");
  assert.equal(flat.confidence, "medium");
  const stale = buildRecommendation(w, wins, wins.baseline, {
    now: NOW, fetchedAt: "2027-01-05T18:00:00Z", hasCurve: true, // 60 min old
  });
  assert.equal(stale.confidence, "low");
});

test("recommendation build: no windows throws, never invents a window", () => {
  assert.throws(() => buildRecommendation(deferrable(), [], null), /No feasible scheduling window/);
});

// --- recommendationAction state machine ------------------------------------

test("recommendation state machine: accept/dismiss/snooze transitions and invalid ones rejected", () => {
  const rec = buildRecommendation(deferrable(), windowsFor(deferrable()), undefined, { now: NOW, hasCurve: true });
  // Snooze requires an until date.
  assert.throws(() => recommendationAction(rec, "snooze", {}), /Snooze requires an until date/);
  assert.throws(() => recommendationAction(rec, "snooze", { until: "not-a-date" }), /invalid/);
  assert.throws(() => recommendationAction(rec, "snooze", { until: "2027-01-01T00:00:00Z", now: NOW }), /in the future/);
  const snoozed = recommendationAction(rec, "snooze", { until: "2027-01-07T00:00:00Z", now: NOW });
  assert.equal(snoozed.status, "snoozed");
  assert.equal(snoozed.snoozedUntil, "2027-01-07T00:00:00.000Z");
  assert.equal(snoozed.statusHistory.length, 2);
  assert.equal(rec.status, "proposed"); // input never mutated
  // Accept is valid from snoozed.
  const accepted = recommendationAction(snoozed, "accept", { now: NOW });
  assert.equal(accepted.status, "accepted");
  assert.equal(accepted.snoozedUntil, null);
  // Accept again, dismiss after accept: rejected.
  assert.throws(() => recommendationAction(accepted, "accept", { now: NOW }), /Cannot accept.*accepted/);
  assert.throws(() => recommendationAction(accepted, "dismiss", { now: NOW }), /Cannot dismiss.*accepted/);
  assert.throws(() => recommendationAction(accepted, "snooze", { until: "2027-01-08T00:00:00Z", now: NOW }), /Cannot snooze.*accepted/);
  // Dismiss from proposed works.
  const dismissed = recommendationAction(rec, "dismiss", { now: NOW });
  assert.equal(dismissed.status, "dismissed");
  assert.throws(() => recommendationAction(dismissed, "accept", { now: NOW }), /Cannot accept.*dismissed/);
  assert.throws(() => recommendationAction(rec, "archive", { now: NOW }), /Invalid recommendation action/);
});

// --- flexibility (engine) ---------------------------------------------------

test("flexibility strict: pinned region with no live data fails instead of substituting", () => {
  const w = deferrable({ regionPreference: "eu-west-2", flexibility: "strict" });
  const noLondon = { ...FULL_OVERRIDES };
  delete noLondon["eu-west-2"];
  assert.throws(
    () => candidateWindows(w, { now: NOW, overrides: noLondon, defaultRegion: "ap-southeast-1" }),
    /Strict flexibility: pinned region eu-west-2 has no live carbon data/
  );
  assert.throws(
    () => scheduleWorkload(w, { now: NOW, overrides: noLondon, defaultRegion: "ap-southeast-1" }),
    /Strict flexibility: pinned region eu-west-2 has no live carbon data/
  );
});

test("flexibility strict: pinned region with live data but no real price fails instead of substituting", () => {
  const partial = JSON.parse(JSON.stringify(TEST_PRICES));
  delete partial.prices["t3.medium"]["eu-west-2"];
  setPriceTable(partial);
  try {
    const w = deferrable({ regionPreference: "eu-west-2", flexibility: "strict" });
    assert.throws(
      () => scheduleWorkload(w, { now: NOW, overrides: FULL_OVERRIDES, defaultRegion: "ap-southeast-1" }),
      /Strict flexibility: pinned region eu-west-2 has no real AWS price/
    );
    assert.throws(
      () => candidateWindows(w, { now: NOW, overrides: FULL_OVERRIDES, defaultRegion: "ap-southeast-1" }),
      /Strict flexibility: pinned region eu-west-2 has no real AWS price/
    );
  } finally {
    setPriceTable(TEST_PRICES);
  }
});

test("flexibility flexible (default): pinned region with no live data falls back to other live regions", () => {
  const w = deferrable({ regionPreference: "eu-west-2" }); // flexible by default
  const noLondon = { ...FULL_OVERRIDES };
  delete noLondon["eu-west-2"];
  // candidateWindows with a pinned-but-dead region yields no candidates
  // (nothing live is allowed), and scheduling reports no feasible window
  // rather than failing hard — the caller can widen the preference.
  assert.deepEqual(candidateWindows(w, { now: NOW, overrides: noLondon }), []);
  assert.throws(
    () => scheduleWorkload(w, { now: NOW, overrides: noLondon, defaultRegion: "ap-southeast-1" }),
    /No feasible scheduling window/
  );
  // With regionPreference "any", flexible scheduling substitutes freely.
  const any = deferrable({ regionPreference: "any" });
  const result = scheduleWorkload(any, { now: NOW, overrides: noLondon, defaultRegion: "ap-southeast-1" });
  assert.notEqual(result.region, "eu-west-2");
  assert.ok(result.greenScore >= 0);
});

test("flexibility validation: invalid value rejected; strict without a pinned region rejected", () => {
  assert.throws(() => validateWorkload(deferrable({ flexibility: "pinned" })), /Invalid flexibility/);
  assert.throws(() => validateWorkload(deferrable({ flexibility: "strict", regionPreference: "any" })), /Strict flexibility requires a pinned regionPreference/);
  assert.doesNotThrow(() => validateWorkload(deferrable({ flexibility: "strict", regionPreference: "eu-west-2" })));
  assert.doesNotThrow(() => validateWorkload(deferrable())); // flexibility defaults to flexible
});

test("flexibility strict urgent: runs only in the pinned region", () => {
  const urgent = {
    name: "Incident report", type: "report", class: "urgent", durationHours: 1,
    computeUnits: 1, instanceType: "t3.medium",
    regionPreference: "eu-west-2", flexibility: "strict",
  };
  const result = scheduleWorkload(urgent, { now: NOW, overrides: FULL_OVERRIDES, defaultRegion: "ap-southeast-1" });
  assert.equal(result.region, "eu-west-2");
});

// --- dryRunSchedule ----------------------------------------------------------

test("dryRunSchedule: pure — returns the schedule result and persists nothing", () => {
  const w = deferrable();
  const result = dryRunSchedule(w, { now: NOW, overrides: FULL_OVERRIDES, defaultRegion: "ap-southeast-1" });
  assert.equal(result.region, "eu-west-2");
  assert.equal(result.startISO, "2027-01-06T12:00:00.000Z");
  assert.equal(w.status, undefined); // workload object untouched
  assert.equal(w.scheduledWindow, undefined);
});

// --- API handlers (isolated temp store, injected live data) ------------------

async function seedWorkloads(workloads) {
  await writeCollection("workloads", workloads);
  await writeCollection("users", {
    "user-1": { id: "user-1", defaultRegion: "ap-southeast-1" },
  });
}

function intensitiesFor(overrides) {
  return {
    values: Object.fromEntries(
      Object.entries(overrides).map(([r, ov]) => [
        r, { region: r, intensity: ov.current, source: ov.source, fetchedAt: ov.fetchedAt, curve: ov.curve },
      ])
    ),
    liveAvailable: true,
    liveErrors: [],
  };
}

test("listRecommendations: sorted by moneySaved desc and merges stored dismissed status", async () => {
  const big = deferrable({ id: "wl-big", name: "Big batch", durationHours: 3, computeUnits: 4 });
  const small = deferrable({ id: "wl-small", name: "Small batch", durationHours: 1, computeUnits: 1 });
  small.recommendation = {
    status: "dismissed",
    statusHistory: [{ at: "2027-01-05T18:00:00Z", action: "dismissed", note: "Not now" }],
    snoozedUntil: null,
  };
  await seedWorkloads({ "wl-big": { ...big, userId: "user-1", status: "queued", createdAt: "2027-01-05T00:00:00Z", history: [] }, "wl-small": { ...small, userId: "user-1", status: "queued", createdAt: "2027-01-05T00:00:00Z", history: [] } });
  const recs = await listRecommendations("user-1", {
    now: NOW, intensities: intensitiesFor(FULL_OVERRIDES), defaultRegion: "ap-southeast-1",
  });
  assert.equal(recs.length, 2);
  assert.ok(recs[0].moneySaved >= recs[1].moneySaved);
  assert.equal(recs[0].workloadId, "wl-big"); // 4 units saves more $
  const smallRec = recs.find((r) => r.workloadId === "wl-small");
  assert.equal(smallRec.status, "dismissed");
  assert.equal(smallRec.statusHistory[0].note, "Not now");
});

test("recommendationAction handler: accept schedules and persists the schedule fields; dismiss/snooze persist state only", async () => {
  const w = deferrable({ id: "wl-acc", name: "Accept me" });
  await seedWorkloads({ "wl-acc": { ...w, userId: "user-1", status: "queued", createdAt: "2027-01-05T00:00:00Z", history: [] } });
  const opts = { now: NOW, intensities: intensitiesFor(FULL_OVERRIDES), defaultRegion: "ap-southeast-1" };
  const snoozed = await apiRecommendationAction("user-1", "wl-acc", "snooze", { ...opts, until: "2027-01-07T00:00:00Z" });
  assert.equal(snoozed.recommendation.status, "snoozed");
  assert.equal(snoozed.status, "queued"); // not scheduled yet
  const accepted = await apiRecommendationAction("user-1", "wl-acc", "accept", opts);
  assert.equal(accepted.status, "scheduled");
  assert.equal(accepted.recommendation.status, "accepted");
  assert.deepEqual(accepted.scheduledWindow, { region: "eu-west-2", startISO: "2027-01-06T12:00:00.000Z", endISO: "2027-01-06T15:00:00.000Z" });
  assert.equal(accepted.greenScore, 47);
  assert.equal(accepted.costScore, 17);
  assert.equal(accepted.carbonScore, 77);
  assert.equal(accepted.costNow, 0.36);
  assert.equal(accepted.costScheduled, 0.3);
  assert.equal(accepted.co2NowG, 516);
  assert.equal(accepted.co2ScheduledG, 120);
  assert.equal(accepted.moneySaved, 0.06);
  assert.equal(accepted.co2AvoidedG, 396);
  assert.ok(accepted.history.some((h) => h.action === "scheduled"));
  // Accept again is rejected (no longer proposed/snoozed).
  await assert.rejects(() => apiRecommendationAction("user-1", "wl-acc", "accept", opts), /Cannot accept.*accepted/);
  // Dismiss on a fresh workload persists state only.
  const w2 = deferrable({ id: "wl-dis", name: "Dismiss me" });
  await seedWorkloads({ "wl-dis": { ...w2, userId: "user-1", status: "queued", createdAt: "2027-01-05T00:00:00Z", history: [] } });
  const dismissed = await apiRecommendationAction("user-1", "wl-dis", "dismiss", opts);
  assert.equal(dismissed.recommendation.status, "dismissed");
  assert.equal(dismissed.status, "queued");
  assert.equal(dismissed.scheduledWindow, undefined);
  await assert.rejects(() => apiRecommendationAction("user-1", "wl-nope", "dismiss", opts), /Workload not found/);
});

test("recordActual: UK window verified against stubbed NESO history; France unavailable, never invented", async () => {
  const uk = deferrable({ id: "wl-uk", name: "UK job" });
  uk.status = "completed";
  uk.scheduledWindow = { region: "eu-west-2", startISO: "2027-01-06T12:00:00.000Z", endISO: "2027-01-06T15:00:00.000Z" };
  uk.costScheduled = 0.3;
  uk.co2ScheduledG = 120;
  const fr = deferrable({ id: "wl-fr", name: "France job", regionPreference: "eu-west-3" });
  fr.status = "completed";
  fr.scheduledWindow = { region: "eu-west-3", startISO: "2027-01-06T12:00:00.000Z", endISO: "2027-01-06T15:00:00.000Z" };
  fr.costScheduled = 0.3;
  fr.co2ScheduledG = 24;
  await seedWorkloads({
    "wl-uk": { ...uk, userId: "user-1", history: [] },
    "wl-fr": { ...fr, userId: "user-1", history: [] },
  });
  // Stubbed history: 150 gCO2/kWh at 2027-01-06T12:00 (forecast was 100).
  const stubHistory = (dateStr) => ({
    date: dateStr,
    curve: { "2027-01-06T12:00:00.000Z": 150, "2027-01-06T13:00:00.000Z": 150, "2027-01-06T14:00:00.000Z": 150 },
  });
  const done = await recordActual("user-1", "wl-uk", { fetchHistorical: stubHistory });
  assert.equal(done.actualCo2G, 180); // 3h x 0.4 x 150
  assert.equal(done.actualCost, 0.3);
  assert.equal(done.actualVsForecast.co2Diff, 60); // 180 - 120 forecast
  assert.equal(done.actualVsForecast.costDiff, 0);
  assert.match(done.actualVsForecast.note, /NESO history/);
  // France: actual unavailable with the reason, no invented number.
  const frDone = await recordActual("user-1", "wl-fr", { fetchHistorical: stubHistory });
  assert.equal(frDone.actualCo2G, null);
  assert.equal(frDone.actualCost, null);
  assert.equal(frDone.actualVsForecast.co2Diff, null);
  assert.match(frDone.actualVsForecast.note, /France has no published CO2 history/);
  // Only a completed workload can have actuals recorded.
  const queued = deferrable({ id: "wl-q", name: "Queued job" });
  await seedWorkloads({ "wl-q": { ...queued, userId: "user-1", status: "queued", history: [] } });
  await assert.rejects(() => recordActual("user-1", "wl-q", { fetchHistorical: stubHistory }), /Only a completed workload/);
});

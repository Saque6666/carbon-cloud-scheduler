// CarbonShift engine unit tests — node:test + node:assert only.
// Live-data semantics are tested with explicit fixtures that SIMULATE live
// API responses (a UK forecast curve + flat live readings). These fixture
// numbers are test data only — the production app never uses them; its
// prices come from src/prices.json and its carbon from the live APIs.

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  REGIONS, intensityAt, liveRegionIds, costOfRun, co2OfRun,
  scoreVsBaseline, baselineNow, candidateWindows, pickBestWindow,
  validateWorkload, scheduleWorkload, setPriceTable, pricePerHour,
} from "../src/engine.mjs";
import { exampleWorkflows } from "../src/seed.mjs";

// Test price table (fixture only): round numbers so expectations are exact.
const TEST_PRICES = {
  source: "test-fixture",
  fetchedAt: "2027-01-01T00:00:00.000Z",
  instanceTypes: {
    "t3.small": { vcpus: 2, memoryGiB: 2 },
    "t3.medium": { vcpus: 2, memoryGiB: 4 },
    "c5.large": { vcpus: 2, memoryGiB: 4 },
    "m5.large": { vcpus: 2, memoryGiB: 8 },
    "r5.large": { vcpus: 2, memoryGiB: 16 },
    "g4dn.xlarge": { vcpus: 4, memoryGiB: 16 },
  },
  prices: {
    "t3.small": { "ap-south-1": 0.05, "eu-west-1": 0.05, "us-east-1": 0.04, "eu-west-2": 0.05, "ap-southeast-1": 0.06 },
    "t3.medium": { "ap-south-1": 0.10, "eu-west-1": 0.10, "us-east-1": 0.05, "eu-west-2": 0.10, "ap-southeast-1": 0.12 },
    "c5.large": { "ap-south-1": 0.08, "eu-west-1": 0.08, "us-east-1": 0.06, "eu-west-2": 0.08, "ap-southeast-1": 0.10 },
    "m5.large": { "ap-south-1": 0.11, "eu-west-1": 0.11, "us-east-1": 0.08, "eu-west-2": 0.11, "ap-southeast-1": 0.13 },
    "r5.large": { "ap-south-1": 0.13, "eu-west-1": 0.13, "us-east-1": 0.10, "eu-west-2": 0.13, "ap-southeast-1": 0.15 },
    "g4dn.xlarge": { "ap-south-1": 0.50, "eu-west-1": 0.50, "us-east-1": 0.40, "eu-west-2": 0.50, "ap-southeast-1": 0.60 },
  },
};
setPriceTable(TEST_PRICES);

// Simulated live UK 48h forecast curve for eu-west-2: midday dip 100,
// evening peak 400, morning 300, otherwise 250. Covers Jan 5-8 2027.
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
  "eu-west-2": { source: "live-uk", fetchedAt: "2027-01-05T00:00:00Z", current: 400, curve: ukCurve() },
  "us-east-1": { source: "live-electricitymaps", fetchedAt: "2027-01-05T00:00:00Z", current: 380 },
  "ap-southeast-1": { source: "live-electricitymaps", fetchedAt: "2027-01-05T00:00:00Z", current: 430 },
  "eu-west-1": { source: "live-electricitymaps", fetchedAt: "2027-01-05T00:00:00Z", current: 210 },
  "ap-south-1": { source: "live-electricitymaps", fetchedAt: "2027-01-05T00:00:00Z", current: 620 },
};

// Partial live data: only London, N. Virginia and Singapore live.
const PARTIAL_OVERRIDES = {
  "eu-west-2": FULL_OVERRIDES["eu-west-2"],
  "us-east-1": FULL_OVERRIDES["us-east-1"],
  "ap-southeast-1": FULL_OVERRIDES["ap-southeast-1"],
};

const NOW = new Date("2027-01-05T19:00:00Z"); // evening peak in the UK curve

function deferrable(over = {}) {
  return {
    name: "Nightly database backup", type: "backup", class: "deferrable",
    durationHours: 3, deadline: new Date("2027-01-06T19:00:00Z").toISOString(),
    computeUnits: 1, instanceType: "t3.medium", regionPreference: "any", ...over,
  };
}

test("price table: real-table shape, unknown instance/region throws — never invented", () => {
  assert.equal(pricePerHour("t3.medium", "us-east-1"), 0.05);
  assert.equal(pricePerHour("g4dn.xlarge", "ap-southeast-1"), 0.6);
  assert.throws(() => pricePerHour("p4d.24xlarge", "us-east-1"), /No real AWS price/);
  assert.throws(() => pricePerHour("t3.medium", "xx-nowhere-1"), /No real AWS price/);
  assert.equal(costOfRun("us-east-1", 3, 1, "t3.medium"), 0.15); // 3h x $0.05
  assert.equal(costOfRun("eu-west-2", 2, 2, "c5.large"), 0.32); // 2h x 2 units x $0.08
});

test("live carbon: curve lookup by hour, flat current fallback, unavailable throws", () => {
  assert.equal(intensityAt("eu-west-2", new Date("2027-01-06T13:00:00Z"), FULL_OVERRIDES), 100); // midday dip
  assert.equal(intensityAt("eu-west-2", new Date("2027-01-05T20:00:00Z"), FULL_OVERRIDES), 400); // evening peak
  assert.equal(intensityAt("us-east-1", new Date("2027-01-05T20:00:00Z"), FULL_OVERRIDES), 380); // flat live reading
  assert.throws(() => intensityAt("ap-south-1", NOW, PARTIAL_OVERRIDES), /Live carbon data unavailable/);
  assert.throws(() => intensityAt("eu-west-1", NOW, {}), /Live carbon data unavailable/);
  assert.deepEqual(liveRegionIds(PARTIAL_OVERRIDES).sort(), ["ap-southeast-1", "eu-west-2", "us-east-1"]);
  assert.deepEqual(liveRegionIds({}), []);
});

test("CO2 formula uses the live intensity at the window start hour", () => {
  // 2h in London at midday: 2 x 0.4 kWh x 100 = 80 g
  assert.equal(co2OfRun("eu-west-2", 2, new Date("2027-01-06T13:00:00Z"), 1, FULL_OVERRIDES), 80);
  // 2h in London in the evening: 2 x 0.4 x 400 = 320 g
  assert.equal(co2OfRun("eu-west-2", 2, new Date("2027-01-05T20:00:00Z"), 1, FULL_OVERRIDES), 320);
});

// Green Score measures improvement over running NOW — not a ranking
// against the other candidates. The two data points below are real:
// the live production case (Paris, 29 Dec 2026) and the earlier engine
// test case. A schedule that saves nothing must never display a perfect
// score.
test("Green Score: zero improvement over running now scores 0, never 100 (live production case)", () => {
  // Live, 29 Dec 2026: best window $0.14 / 18 g vs running now $0.14 /
  // 18 g — the old min-max formula scored this 100 (cost 100, carbon
  // 100) with $0.00 saved and 0 g avoided. It must score 0.
  assert.deepEqual(scoreVsBaseline(0.14, 18, 0.14, 18), { costScore: 0, carbonScore: 0, greenScore: 0 });
});

test("Green Score: real savings score as the % saved on each axis (earlier engine case)", () => {
  // $0.36 / 516 g → $0.15 / 456 g: 58% of the cost saved, 12% of the CO₂
  // avoided, Green Score 35 (their 50/50 average). The old formula
  // scored this 73 — a ranking against the other windows, not the saving.
  assert.deepEqual(scoreVsBaseline(0.15, 456, 0.36, 516), { costScore: 58, carbonScore: 12, greenScore: 35 });
});

test("Green Score: components are the % saved vs running now, clamped at 0", () => {
  assert.deepEqual(scoreVsBaseline(0.1, 100, 0.5, 500), { costScore: 80, carbonScore: 80, greenScore: 80 });
  assert.deepEqual(scoreVsBaseline(0.5, 500, 0.5, 500), { costScore: 0, carbonScore: 0, greenScore: 0 });
  // Worse than running now on an axis scores 0 on that axis, never negative.
  assert.deepEqual(scoreVsBaseline(0.6, 600, 0.5, 500), { costScore: 0, carbonScore: 0, greenScore: 0 });
  assert.deepEqual(scoreVsBaseline(0.1, 600, 0.5, 500), { costScore: 80, carbonScore: 0, greenScore: 40 });
  // A zero run-now baseline cannot divide: that axis scores 0.
  assert.deepEqual(scoreVsBaseline(0, 0, 0, 0), { costScore: 0, carbonScore: 0, greenScore: 0 });
});

test("baseline: default region when live and priced, else cheapest live region", () => {
  const b = baselineNow({ durationHours: 3, computeUnits: 1, instanceType: "t3.medium", now: NOW, overrides: FULL_OVERRIDES, defaultRegion: "ap-southeast-1" });
  assert.equal(b.region, "ap-southeast-1");
  assert.equal(b.cost, 0.36);
  assert.equal(b.co2, 516);
  // Default region with no live data: cheapest live region wins the fallback.
  const b2 = baselineNow({ durationHours: 3, computeUnits: 1, instanceType: "t3.medium", now: NOW, overrides: FULL_OVERRIDES, defaultRegion: "xx-nowhere-1" });
  assert.equal(b2.region, "us-east-1"); // $0.05/h is the cheapest live price
  assert.equal(b2.cost, 0.15);
  assert.equal(b2.co2, 456);
});

test("candidate windows exclude regions with no live data", () => {
  const wins = candidateWindows(deferrable(), { now: NOW, overrides: PARTIAL_OVERRIDES });
  assert.ok(wins.length > 0);
  assert.ok(wins.every((w) => ["eu-west-2", "us-east-1", "ap-southeast-1"].includes(w.region)));
  assert.ok(!wins.some((w) => ["ap-south-1", "eu-west-1"].includes(w.region)));
  for (const w of wins) {
    assert.ok(Number.isInteger(w.costScore) && w.costScore >= 0 && w.costScore <= 100);
    assert.ok(Number.isInteger(w.carbonScore) && w.carbonScore >= 0 && w.carbonScore <= 100);
    assert.ok(Math.abs(w.greenScore - Math.round(0.5 * w.costScore + 0.5 * w.carbonScore)) <= 1);
  }
  // No live data at all -> no candidates at all.
  assert.deepEqual(candidateWindows(deferrable(), { now: NOW, overrides: {} }), []);
});

test("window selection picks the greenest window, tie-broken by lower cost, then lower CO2, then earlier start", () => {
  const wins = candidateWindows(deferrable(), { now: NOW, overrides: FULL_OVERRIDES });
  const best = pickBestWindow(deferrable(), { now: NOW, overrides: FULL_OVERRIDES });
  assert.equal(best.startISO, wins[0].startISO);
  assert.equal(best.region, wins[0].region);
  const maxScore = Math.max(...wins.map((w) => w.greenScore));
  assert.equal(best.greenScore, maxScore);
  const top = wins.filter((w) => w.greenScore === maxScore);
  const minCost = Math.min(...top.map((w) => w.cost));
  assert.equal(best.cost, minCost);
  const cheapest = top.filter((w) => w.cost === minCost);
  const minCo2 = Math.min(...cheapest.map((w) => w.co2G));
  assert.equal(best.co2G, minCo2);
});

test("deadline rejection: deferrable workload whose deadline is before now + duration", () => {
  assert.throws(
    () => scheduleWorkload(deferrable({ deadline: new Date("2027-01-05T21:00:00Z").toISOString() }), { now: NOW, overrides: FULL_OVERRIDES, defaultRegion: "ap-southeast-1" }),
    /Deadline is too soon/
  );
  assert.throws(
    () => validateWorkload(deferrable({ deadline: null })),
    /Deadline is required/
  );
});

test("scheduling with no live data at all refuses instead of inventing numbers", () => {
  assert.throws(
    () => scheduleWorkload(deferrable(), { now: NOW, overrides: {}, defaultRegion: "ap-southeast-1" }),
    /Live carbon data is unavailable/
  );
  const urgent = { name: "Incident report", type: "report", class: "urgent", durationHours: 1, computeUnits: 1, instanceType: "t3.medium", regionPreference: "any" };
  assert.throws(
    () => scheduleWorkload(urgent, { now: NOW, overrides: {}, defaultRegion: "ap-southeast-1" }),
    /Live carbon data is unavailable/
  );
});

test("urgent workloads run immediately in the lowest-carbon LIVE region", () => {
  const urgent = { name: "Incident report", type: "report", class: "urgent", durationHours: 1, computeUnits: 1, instanceType: "t3.medium", regionPreference: "any" };
  const result = scheduleWorkload(urgent, { now: NOW, overrides: FULL_OVERRIDES, defaultRegion: "ap-southeast-1" });
  assert.equal(result.mode, "urgent");
  assert.equal(result.region, "eu-west-1"); // Ireland 210 is the lowest live reading
  assert.equal(result.startISO, NOW.toISOString());
  assert.equal(result.costNow, 0.12); // 1h x $0.12 (Singapore default)
  assert.equal(result.co2NowG, 172); // 1 x 0.4 x 430
  assert.equal(result.costScheduled, 0.1);
  assert.equal(result.co2ScheduledG, 84); // 1 x 0.4 x 210
  assert.equal(result.moneySaved, 0.02);
  assert.equal(result.co2AvoidedG, 88);
  // Scores are the improvement over running now in Singapore: 17% of the
  // cost saved, 51% of the CO₂ avoided, Green Score 34.
  assert.equal(result.costScore, 17);
  assert.equal(result.carbonScore, 51);
  assert.equal(result.greenScore, 34);
});

test("before/after: a deferrable job moved to the best live window saves BOTH money and CO2 (Singapore default)", () => {
  const result = scheduleWorkload(deferrable(), { now: NOW, overrides: FULL_OVERRIDES, defaultRegion: "ap-southeast-1" });
  // Best improvement over running now in Singapore is London's midday dip
  // (12:00–15:00, 100 gCO₂/kWh): 17% of the cost saved, 77% of the CO₂
  // avoided, Green Score 47. The cheapest window (us-east-1 now, $0.15 /
  // 456 g, score 35) saves more money but far less CO₂.
  assert.equal(result.region, "eu-west-2");
  assert.equal(result.startISO, "2027-01-06T12:00:00.000Z");
  assert.equal(result.endISO, "2027-01-06T15:00:00.000Z");
  assert.equal(result.costNow, 0.36); // 3h x $0.12
  assert.equal(result.co2NowG, 516); // 3 x 0.4 x 430
  assert.equal(result.costScheduled, 0.3); // 3h x $0.10
  assert.equal(result.co2ScheduledG, 120); // 3 x 0.4 x 100
  assert.equal(result.moneySaved, 0.06);
  assert.equal(result.co2AvoidedG, 396);
  assert.equal(result.greenScore, 47);
  assert.equal(result.costScore, 17);
  assert.equal(result.carbonScore, 77);
  assert.ok(result.moneySaved > 0 && result.co2AvoidedG > 0);
});

// Zero improvement over running now scores 0 — the live production case
// (Paris, 29 Dec 2026: best window $0.14 / 18 g vs running now $0.14 /
// 18 g, which the old formula scored 100). Here a single live region with
// flat intensity: every window equals running now.
test("zero improvement: when the best window equals running now the Green Score is 0", () => {
  const flatLondon = { "eu-west-2": { source: "live-uk", fetchedAt: "2027-01-05T00:00:00Z", current: 100 } };
  const result = scheduleWorkload(deferrable(), { now: NOW, overrides: flatLondon, defaultRegion: "eu-west-2" });
  assert.equal(result.region, "eu-west-2");
  assert.equal(result.startISO, "2027-01-05T19:00:00.000Z"); // best window is right now
  assert.equal(result.costNow, 0.3);
  assert.equal(result.co2NowG, 120);
  assert.equal(result.costScheduled, 0.3);
  assert.equal(result.co2ScheduledG, 120);
  assert.equal(result.moneySaved, 0);
  assert.equal(result.co2AvoidedG, 0);
  assert.equal(result.greenScore, 0);
  assert.equal(result.costScore, 0);
  assert.equal(result.carbonScore, 0);
});

test("region preference pinned to London rides the midday dip", () => {
  const result = scheduleWorkload(deferrable({ regionPreference: "eu-west-2" }), { now: NOW, overrides: FULL_OVERRIDES, defaultRegion: "ap-southeast-1" });
  assert.equal(result.region, "eu-west-2");
  assert.equal(result.startISO, "2027-01-06T12:00:00.000Z");
  assert.equal(result.endISO, "2027-01-06T15:00:00.000Z");
  // 17% of the cost saved, 77% of the CO₂ avoided vs running now in
  // Singapore — Green Score 47, not 100: 100 would mean free and zero-carbon.
  assert.equal(result.greenScore, 47);
  assert.equal(result.costScore, 17);
  assert.equal(result.carbonScore, 77);
  assert.equal(result.costNow, 0.36);
  assert.equal(result.co2NowG, 516);
  assert.equal(result.costScheduled, 0.3);
  assert.equal(result.co2ScheduledG, 120); // 3 x 0.4 x 100
  assert.equal(result.moneySaved, 0.06);
  assert.equal(result.co2AvoidedG, 396);
});

test("every example workflow saves BOTH money and CO2 at every hour of the day (Singapore default)", () => {
  const examples = exampleWorkflows(new Date("2027-01-05T00:00:00Z"));
  assert.equal(examples.length, 6);
  assert.ok(examples.every((w) => w.example === true && w.instanceType && w.notes));
  for (const s of examples) {
    for (let h = 0; h < 24; h++) {
      const now = new Date(Date.UTC(2027, 0, 5, h, 0, 0));
      if (new Date(s.deadline).getTime() < now.getTime() + s.durationHours * 3600_000) continue; // deadline passed
      const r = scheduleWorkload({ ...s }, { now, overrides: FULL_OVERRIDES, defaultRegion: "ap-southeast-1" });
      assert.ok(r.moneySaved > 0, `${s.name} at hour ${h}: moneySaved=${r.moneySaved}`);
      assert.ok(r.co2AvoidedG > 0, `${s.name} at hour ${h}: co2AvoidedG=${r.co2AvoidedG}`);
    }
  }
});

test("region preference is respected", () => {
  const wins = candidateWindows(deferrable({ regionPreference: "eu-west-2" }), { now: NOW, overrides: FULL_OVERRIDES });
  assert.ok(wins.length > 0);
  assert.ok(wins.every((w) => w.region === "eu-west-2"));
});

test("invalid instance type is rejected", () => {
  assert.throws(() => validateWorkload(deferrable({ instanceType: "p4d.24xlarge" })), /Invalid instance type/);
});

// A region with live carbon data but NO real price for the instance type is
// skipped, not fatal — the schedule still works across the regions that do
// have real prices, and the skipped region is reported as unavailable.
// (This is the bug the parent's test run caught: eu-west-3 live but
// unpriced failed the whole schedule call with a 400.)
test("missing price: a live region without a real price is skipped and reported, schedule still succeeds", () => {
  const partial = JSON.parse(JSON.stringify(TEST_PRICES));
  delete partial.prices["t3.medium"]["eu-west-1"]; // Ireland live (210 g) but unpriced
  setPriceTable(partial);
  try {
    const result = scheduleWorkload(deferrable(), { now: NOW, overrides: FULL_OVERRIDES, defaultRegion: "ap-southeast-1" });
    // Same best window as with the full table (London midday dip) — Ireland
    // was never the winner — but it is now reported as unavailable.
    assert.equal(result.region, "eu-west-2");
    assert.equal(result.startISO, "2027-01-06T12:00:00.000Z");
    assert.deepEqual(result.unavailableRegions, [{ region: "eu-west-1", reason: "no-real-price" }]);
    const wins = candidateWindows(deferrable(), { now: NOW, overrides: FULL_OVERRIDES });
    assert.ok(wins.length > 0);
    assert.ok(wins.every((w) => w.region !== "eu-west-1"));
    assert.deepEqual(wins.unavailableRegions, [{ region: "eu-west-1", reason: "no-real-price" }]);
  } finally {
    setPriceTable(TEST_PRICES);
  }
});

test("missing price: urgent workloads run in the lowest-carbon PRICED live region", () => {
  const partial = JSON.parse(JSON.stringify(TEST_PRICES));
  delete partial.prices["t3.medium"]["eu-west-1"];
  setPriceTable(partial);
  try {
    const urgent = { name: "Hot fix deploy", type: "other", class: "urgent", durationHours: 1, computeUnits: 1, instanceType: "t3.medium", regionPreference: "any" };
    const result = scheduleWorkload(urgent, { now: NOW, overrides: FULL_OVERRIDES, defaultRegion: "ap-southeast-1" });
    // Ireland (210 g) is skipped for lack of a price; next lowest is N. Virginia (380 g).
    assert.equal(result.region, "us-east-1");
    assert.deepEqual(result.unavailableRegions, [{ region: "eu-west-1", reason: "no-real-price" }]);
  } finally {
    setPriceTable(TEST_PRICES);
  }
});

test("missing price: no priced live region at all refuses with a clear message, never a bare price error", () => {
  const empty = JSON.parse(JSON.stringify(TEST_PRICES));
  empty.prices["t3.medium"] = {};
  setPriceTable(empty);
  try {
    assert.throws(
      () => scheduleWorkload(deferrable(), { now: NOW, overrides: FULL_OVERRIDES, defaultRegion: "ap-southeast-1" }),
      /No real AWS price is available for t3\.medium/
    );
  } finally {
    setPriceTable(TEST_PRICES);
  }
});

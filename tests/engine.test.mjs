// CarbonShift engine unit tests — node:test + node:assert only.
// Live-data semantics are tested with explicit fixtures that SIMULATE live
// API responses (a UK forecast curve + flat live readings). These fixture
// numbers are test data only — the production app never uses them; its
// prices come from src/prices.json and its carbon from the live APIs.

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  REGIONS, intensityAt, liveRegionIds, costOfRun, co2OfRun,
  greenScore, scoreComponents, candidateWindows, pickBestWindow,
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

test("Green Score math: best on both axes scores 100, worst scores 0", () => {
  assert.equal(greenScore(0.1, 100, 0.1, 0.5, 100, 500), 100);
  assert.equal(greenScore(0.5, 500, 0.1, 0.5, 100, 500), 0);
  assert.equal(greenScore(0.3, 300, 0.1, 0.5, 100, 500), 50);
});

test("Green Score edge case: all costs equal still scores the carbon axis (costScore = 1)", () => {
  const s = scoreComponents(0.2, 200, 0.2, 0.2, 100, 500);
  assert.equal(s.costScore, 100);
  assert.equal(s.carbonScore, 75); // 1 - (200-100)/(500-100) = 0.75
  assert.equal(s.greenScore, 88); // round(100 * (0.5*1 + 0.5*0.75)) = 88
  assert.equal(greenScore(0.2, 200, 0.2, 0.2, 100, 500), 88);
  const s2 = scoreComponents(0.2, 100, 0.2, 0.2, 100, 100);
  assert.equal(s2.costScore, 100);
  assert.equal(s2.carbonScore, 100);
  assert.equal(s2.greenScore, 100);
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

test("window selection picks the greenest window, tie-broken by lower cost then earlier start", () => {
  const wins = candidateWindows(deferrable(), { now: NOW, overrides: FULL_OVERRIDES });
  const best = pickBestWindow(deferrable(), { now: NOW, overrides: FULL_OVERRIDES });
  assert.equal(best.startISO, wins[0].startISO);
  assert.equal(best.region, wins[0].region);
  const maxScore = Math.max(...wins.map((w) => w.greenScore));
  assert.equal(best.greenScore, maxScore);
  const top = wins.filter((w) => w.greenScore === maxScore);
  const minCost = Math.min(...top.map((w) => w.cost));
  assert.equal(best.cost, minCost);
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
  assert.equal(result.carbonScore, 100); // lowest carbon of all live regions right now
  assert.equal(result.costNow, 0.12); // 1h x $0.12 (Singapore default)
  assert.equal(result.co2NowG, 172); // 1 x 0.4 x 430
  assert.equal(result.costScheduled, 0.1);
  assert.equal(result.co2ScheduledG, 84); // 1 x 0.4 x 210
  assert.equal(result.moneySaved, 0.02);
  assert.equal(result.co2AvoidedG, 88);
});

test("before/after: a deferrable job moved to the best live window saves BOTH money and CO2 (Singapore default)", () => {
  const result = scheduleWorkload(deferrable(), { now: NOW, overrides: FULL_OVERRIDES, defaultRegion: "ap-southeast-1" });
  // Cheapest live region (us-east-1, $0.05) wins the 50/50 blend at the earliest hour.
  assert.equal(result.region, "us-east-1");
  assert.equal(result.startISO, "2027-01-05T19:00:00.000Z");
  assert.equal(result.endISO, "2027-01-05T22:00:00.000Z");
  assert.equal(result.costNow, 0.36); // 3h x $0.12
  assert.equal(result.co2NowG, 516); // 3 x 0.4 x 430
  assert.equal(result.costScheduled, 0.15); // 3h x $0.05
  assert.equal(result.co2ScheduledG, 456); // 3 x 0.4 x 380
  assert.equal(result.moneySaved, 0.21);
  assert.equal(result.co2AvoidedG, 60);
  assert.equal(result.greenScore, 73);
  assert.equal(result.costScore, 100);
  assert.equal(result.carbonScore, 46);
  assert.ok(result.moneySaved > 0 && result.co2AvoidedG > 0);
});

test("region preference pinned to London rides the midday dip", () => {
  const result = scheduleWorkload(deferrable({ regionPreference: "eu-west-2" }), { now: NOW, overrides: FULL_OVERRIDES, defaultRegion: "ap-southeast-1" });
  assert.equal(result.region, "eu-west-2");
  assert.equal(result.startISO, "2027-01-06T12:00:00.000Z");
  assert.equal(result.endISO, "2027-01-06T15:00:00.000Z");
  assert.equal(result.greenScore, 100); // cheapest+cleanest hour in the only allowed region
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
    // Same best window as with the full table (us-east-1) — Ireland was
    // never the winner — but it is now reported as unavailable.
    assert.equal(result.region, "us-east-1");
    assert.equal(result.startISO, "2027-01-05T19:00:00.000Z");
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

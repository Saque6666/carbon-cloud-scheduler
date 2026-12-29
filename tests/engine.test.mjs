// CarbonShift engine unit tests — node:test + node:assert only.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  REGIONS, profileMultiplier, intensityAt, costOfRun, co2OfRun,
  greenScore, scoreComponents, candidateWindows, pickBestWindow,
  validateWorkload, scheduleWorkload,
} from "../src/engine.mjs";
import { sampleWorkloads } from "../src/seed.mjs";

const NOW = new Date("2027-01-05T19:00:00Z"); // evening peak (multiplier 1.25)

function deferrable(over = {}) {
  return {
    name: "Nightly database backup", type: "backup", class: "deferrable",
    durationHours: 3, deadline: new Date("2027-01-06T19:00:00Z").toISOString(),
    computeUnits: 1, regionPreference: "any", ...over,
  };
}

test("day profile: midday solar dip is lower than evening peak", () => {
  assert.equal(profileMultiplier(13), 0.8);
  assert.equal(profileMultiplier(20), 1.25);
  assert.ok(profileMultiplier(13) < profileMultiplier(20));
});

test("cost and CO2 formulas match the reference data", () => {
  assert.equal(costOfRun("us-east-1", 3), 0.14); // 3h x $0.046 = $0.138 -> $0.14
  assert.equal(costOfRun("eu-west-2", 2), 0.12); // 2h x $0.058 = $0.116 -> $0.12
  // 2h in London at midday: 2 x 0.4 kWh x (190 x 0.8) = 121.6 g
  assert.equal(co2OfRun("eu-west-2", 2, new Date("2027-01-05T13:00:00Z")), 121.6);
});

test("Green Score math: best on both axes scores 100, worst scores 0", () => {
  assert.equal(greenScore(0.1, 100, 0.1, 0.5, 100, 500), 100);
  assert.equal(greenScore(0.5, 500, 0.1, 0.5, 100, 500), 0);
  assert.equal(greenScore(0.3, 300, 0.1, 0.5, 100, 500), 50);
});

test("Green Score edge case: all costs equal still scores the carbon axis (costScore = 1)", () => {
  // All candidates cost the same: costScore must be 1, not NaN / 0.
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

test("score components are exposed separately on every candidate window", () => {
  const wins = candidateWindows(deferrable(), { now: NOW });
  assert.ok(wins.length > 0);
  for (const w of wins) {
    assert.ok(Number.isInteger(w.costScore) && w.costScore >= 0 && w.costScore <= 100);
    assert.ok(Number.isInteger(w.carbonScore) && w.carbonScore >= 0 && w.carbonScore <= 100);
    // Green Score is the 50/50 blend of the two components (within rounding).
    assert.ok(Math.abs(w.greenScore - Math.round(0.5 * w.costScore + 0.5 * w.carbonScore)) <= 1);
  }
});

test("window selection picks the greenest window, tie-broken by lower cost then earlier start", () => {
  const wins = candidateWindows(deferrable(), { now: NOW });
  const best = pickBestWindow(deferrable(), { now: NOW });
  assert.equal(best.startISO, wins[0].startISO);
  assert.equal(best.region, wins[0].region);
  const maxScore = Math.max(...wins.map((w) => w.greenScore));
  assert.equal(best.greenScore, maxScore);
  // Among windows with the top score, the best must have the lowest cost.
  const top = wins.filter((w) => w.greenScore === maxScore);
  const minCost = Math.min(...top.map((w) => w.cost));
  assert.equal(best.cost, minCost);
});

test("deadline rejection: deferrable workload whose deadline is before now + duration", () => {
  assert.throws(
    () => scheduleWorkload(deferrable({ deadline: new Date("2027-01-05T21:00:00Z").toISOString() }), { now: NOW, defaultRegion: "ap-southeast-1" }),
    /Deadline is too soon/
  );
  assert.throws(
    () => validateWorkload(deferrable({ deadline: null })),
    /Deadline is required/
  );
});

test("urgent workloads run immediately in the lowest-carbon region", () => {
  const urgent = { name: "Incident report", type: "report", class: "urgent", durationHours: 1, computeUnits: 1, regionPreference: "any" };
  const result = scheduleWorkload(urgent, { now: NOW, defaultRegion: "ap-southeast-1" });
  assert.equal(result.mode, "urgent");
  assert.equal(result.region, "eu-west-2"); // London has the lowest baseline (190)
  assert.equal(result.startISO, NOW.toISOString());
  assert.equal(result.carbonScore, 100); // lowest carbon of all regions right now
  assert.ok(result.co2AvoidedG > 0);
});

test("before/after: a deferrable job moved off-peak saves BOTH money and CO2 (Singapore default region)", () => {
  const result = scheduleWorkload(deferrable(), { now: NOW, defaultRegion: "ap-southeast-1" });
  // Verified concrete numbers for this exact input:
  assert.equal(result.region, "us-east-1");
  assert.equal(result.startISO, "2027-01-06T12:00:00.000Z");
  assert.equal(result.endISO, "2027-01-06T15:00:00.000Z");
  assert.equal(result.costNow, 0.17);
  assert.equal(result.co2NowG, 645);
  assert.equal(result.costScheduled, 0.14);
  assert.equal(result.co2ScheduledG, 364.8);
  assert.equal(result.moneySaved, 0.03);
  assert.equal(result.co2AvoidedG, 280.2);
  assert.equal(result.greenScore, 88);
  assert.equal(result.costScore, 100);
  assert.equal(result.carbonScore, 76);
  assert.ok(result.moneySaved > 0 && result.co2AvoidedG > 0);
});

test("every seeded sample workload saves BOTH money and CO2 at every hour of the day (Singapore default)", () => {
  const samples = sampleWorkloads(new Date("2027-01-05T00:00:00Z"));
  for (const s of samples) {
    for (let h = 0; h < 24; h++) {
      const now = new Date(Date.UTC(2027, 0, 5, h, 0, 0));
      if (new Date(s.deadline).getTime() < now.getTime() + s.durationHours * 3600_000) continue; // deadline passed
      const r = scheduleWorkload({ ...s }, { now, defaultRegion: "ap-southeast-1" });
      assert.ok(r.moneySaved > 0, `${s.name} at hour ${h}: moneySaved=${r.moneySaved}`);
      assert.ok(r.co2AvoidedG > 0, `${s.name} at hour ${h}: co2AvoidedG=${r.co2AvoidedG}`);
    }
  }
});

test("region preference is respected", () => {
  const wins = candidateWindows(deferrable({ regionPreference: "eu-west-2" }), { now: NOW });
  assert.ok(wins.length > 0);
  assert.ok(wins.every((w) => w.region === "eu-west-2"));
});

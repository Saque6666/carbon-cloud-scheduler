// CarbonShift backtest tests — node:test + node:assert only.
// All history is stubbed via injectable fetchHistorical; no network.
// Fixture numbers are test data only — production uses real NESO history.

import { test } from "node:test";
import assert from "node:assert/strict";
import { runBacktest, fetchUkHistorical, normalizeHistoricalCurve } from "../src/backtest.mjs";
import { setPriceTable } from "../src/engine.mjs";

const TEST_PRICES = {
  source: "test-fixture",
  fetchedAt: "2027-01-01T00:00:00.000Z",
  instanceTypes: { "t3.medium": { vcpus: 2, memoryGiB: 4 } },
  prices: {
    "t3.medium": { "eu-west-2": 0.10, "eu-west-3": 0.10, "us-east-1": 0.05 },
  },
};
setPriceTable(TEST_PRICES);

// Stubbed NESO history: evening peak 400 (18:00–21:00), night dip 100
// (02:00–05:00), otherwise 250/300. Same shape every night.
function stubCurve(dateStr) {
  const curve = {};
  const base = new Date(`${dateStr}T00:00:00.000Z`);
  for (let h = 0; h < 24; h++) {
    const d = new Date(base.getTime() + h * 3600_000);
    const hh = d.getUTCHours();
    curve[d.toISOString()] = hh >= 18 && hh <= 21 ? 400 : hh >= 2 && hh <= 5 ? 100 : hh >= 6 && hh <= 8 ? 300 : 250;
  }
  return { date: dateStr, curve };
}

const NOW = new Date("2027-01-10T12:00:00Z");

test("backtest: 0 misses over 3 stubbed nights, saved% math is exact", async () => {
  const result = await runBacktest({
    nights: 3, region: "eu-west-2", durationHours: 2,
    instanceType: "t3.medium", computeUnits: 1,
    fetchHistorical: stubCurve, now: NOW,
  });
  assert.equal(result.nights, 3);
  assert.equal(result.simulated, 3);
  assert.equal(result.misses, 0);
  assert.equal(result.missRate, 0);
  assert.equal(result.feasible, 3);
  assert.equal(result.details.length, 3);
  // Best 2h window is the 02:00 dip (100 g): cost is flat $0.10/h in
  // London so money saved is $0.00, CO2 320 g -> 80 g = 75% avoided.
  // savedPct = 50/50 blend = 37.5.
  for (const d of result.details) {
    assert.equal(d.feasible, true);
    assert.ok(d.chosenStart.endsWith("T02:00:00.000Z"));
    assert.equal(d.moneySaved, 0);
    assert.equal(d.co2AvoidedG, 240);
    assert.equal(d.co2SavedPct, 75);
    assert.equal(d.savedPct, 37.5);
  }
  assert.equal(result.savedPctMean, 37.5);
  assert.equal(result.savedPctMedian, 37.5);
  assert.equal(result.savedCo2PctMean, 75);
  assert.equal(result.savedMoneyPctMean, 0);
  assert.ok(result.savedCi95.low <= 37.5 && 37.5 <= result.savedCi95.high);
});

test("backtest: nights are capped at 30", async () => {
  let calls = 0;
  const counting = (dateStr) => { calls += 1; return stubCurve(dateStr); };
  const result = await runBacktest({
    nights: 90, region: "eu-west-2", durationHours: 1,
    fetchHistorical: counting, now: NOW,
  });
  assert.equal(result.nights, 30);
  assert.equal(result.details.length, 30);
  assert.equal(calls, 60); // 30 nights x 2 calendar dates each
});

test("backtest: a job longer than the 18:00–08:00 window misses every night", async () => {
  const result = await runBacktest({
    nights: 2, region: "eu-west-2", durationHours: 20,
    fetchHistorical: stubCurve, now: NOW,
  });
  assert.equal(result.misses, 2);
  assert.equal(result.missRate, 1);
  assert.equal(result.feasible, 0);
  assert.equal(result.savedPctMean, 0);
  assert.ok(result.details.every((d) => d.feasible === false && typeof d.reason === "string"));
});

test("backtest: a night with no history data is a miss, not invented data", async () => {
  const empty = () => ({ date: "2027-01-09", curve: {} });
  const result = await runBacktest({
    nights: 1, region: "eu-west-2", durationHours: 1,
    fetchHistorical: empty, now: NOW,
  });
  assert.equal(result.misses, 1);
  assert.match(result.details[0].reason, /No historical intensity data/);
});

test("fetchUkHistorical: aggregates half-hourly actuals to hourly means", async () => {
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    assert.ok(String(url).includes("api.carbonintensity.org.uk/intensity/2027-01-09"));
    return {
      ok: true, status: 200,
      json: async () => ({
        data: [
          { from: "2027-01-09T02:00:00.000Z", intensity: { actual: 100, forecast: 120 } },
          { from: "2027-01-09T02:30:00.000Z", intensity: { actual: 140, forecast: 120 } },
          { from: "2027-01-09T03:00:00.000Z", intensity: { actual: null, forecast: 200 } },
        ],
      }),
    };
  };
  try {
    const out = await fetchUkHistorical("2027-01-09");
    assert.equal(out.date, "2027-01-09");
    assert.equal(out.curve["2027-01-09T02:00:00.000Z"], 120); // mean(100, 140)
    assert.equal(out.curve["2027-01-09T03:00:00.000Z"], 200); // forecast fallback
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("normalizeHistoricalCurve accepts a bare curve, a {curve} object, and NESO slots", () => {
  assert.deepEqual(normalizeHistoricalCurve({ "2027-01-09T02:00:00.000Z": 120 }), { "2027-01-09T02:00:00.000Z": 120 });
  assert.deepEqual(normalizeHistoricalCurve({ curve: { a: 1 } }), { a: 1 });
  assert.deepEqual(
    normalizeHistoricalCurve([{ from: "2027-01-09T02:00:00.000Z", intensity: { actual: 100 } }]),
    { "2027-01-09T02:00:00.000Z": 100 }
  );
});

test("fetchUkHistorical: uses the range endpoint — /intensity/{date} alone returns one slot", async () => {
  // Regression: the NESO /intensity/{date} endpoint returns a single
  // half-hour slot, not the day. With it, every backtest night was a
  // "miss" (no 18:00 intensity). The range form returns the full day.
  const realFetch = globalThis.fetch;
  let seenUrl = null;
  const slots = [];
  for (let h = 0; h < 24; h++) {
    for (const m of [0, 30]) {
      const from = new Date(`2027-01-09T${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:00.000Z`);
      slots.push({ from: from.toISOString(), intensity: { actual: 100 + h, forecast: 100 + h } });
    }
  }
  globalThis.fetch = async (url) => {
    seenUrl = String(url);
    return { ok: true, status: 200, json: async () => ({ data: slots }) };
  };
  try {
    const out = await fetchUkHistorical("2027-01-09");
    assert.ok(seenUrl.includes("/intensity/2027-01-09T00:00Z/2027-01-10T00:00Z"), seenUrl);
    assert.equal(Object.keys(out.curve).length, 24);
    assert.equal(out.curve["2027-01-09T18:00:00.000Z"], 118);
  } finally {
    globalThis.fetch = realFetch;
  }
});

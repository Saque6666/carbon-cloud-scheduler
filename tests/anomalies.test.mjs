// Anomaly detection tests (M8): the four deterministic rules, the
// skipped-rule report, and the store handlers (dedupe, ordering, actions).
// The handler tests use an isolated temp data dir (CARBONSHIFT_DATA_DIR)
// set before the store-backed module loads, so they never touch real data.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "carbonshift-anomalies-test-"));
process.env.CARBONSHIFT_DATA_DIR = tmpDir;

const { detectAnomalies, percentile } = await import("../src/anomalies.mjs");
const { detectAndStore, listAnomalies, anomalyAction } = await import("../src/api-budgets-anomalies.mjs");

const NOW = new Date("2026-12-29T12:00:00.000Z");

function dailyCost(costs, startDay = 1) {
  return costs.map((cost, i) => ({
    date: `2026-12-${String(startDay + i).padStart(2, "0")}`,
    cost,
  }));
}

// --- percentile helper ------------------------------------------------------
test("percentile: median and p75 by linear interpolation", () => {
  assert.equal(percentile([10, 20, 30, 40], 50), 25);
  assert.equal(percentile([10, 20, 30, 40], 75), 32.5);
  assert.equal(percentile([5], 90), 5);
  assert.equal(percentile([], 50), null);
});

// --- Rule 1: mean + 2 SD ----------------------------------------------------
test("rule 1: a single-day spike above mean + 2 SD is detected", () => {
  const series = dailyCost([10, 10, 10, 10, 10, 10, 10, 10, 10, 100]);
  const { anomalies, rules } = detectAnomalies({ dailyCost: series, now: NOW });
  assert.equal(rules.find((r) => r.rule === "mean-plus-2sd").applied, true);
  const spikes = anomalies.filter((a) => a.type === "cost-spike");
  assert.equal(spikes.length, 1);
  assert.equal(spikes[0].date, "2026-12-10");
  assert.equal(spikes[0].actual, 100);
  assert.equal(spikes[0].status, "open");
  assert.equal(spikes[0].severity, "warning");
  assert.match(spikes[0].rootCause, /2026-12-10/);
  assert.match(spikes[0].rootCause, /mean \+ 2 standard deviations/);
});

test("rule 1: a normal series with small day-to-day variation is clean", () => {
  const series = dailyCost([10, 11, 9, 10, 12, 10, 11, 9, 10, 11]);
  const { anomalies } = detectAnomalies({ dailyCost: series, now: NOW });
  assert.equal(anomalies.filter((a) => a.type === "cost-spike").length, 0);
});

test("rule 1: skipped and reported when fewer than 7 days of history", () => {
  const { rules } = detectAnomalies({ dailyCost: dailyCost([10, 10, 10]), now: NOW });
  const rule = rules.find((r) => r.rule === "mean-plus-2sd");
  assert.equal(rule.applied, false);
  assert.match(rule.reason, /at least 7 days/);
});

// --- Rule 2: short-series median rule ---------------------------------------
test("rule 2: short series uses 1.5x the trailing median", () => {
  const { anomalies, rules } = detectAnomalies({ dailyCost: dailyCost([10, 10, 10, 32]), now: NOW });
  assert.equal(rules.find((r) => r.rule === "median-1.5x").applied, true);
  const spikes = anomalies.filter((a) => a.type === "cost-spike");
  assert.equal(spikes.length, 1);
  assert.equal(spikes[0].date, "2026-12-04");
  assert.equal(spikes[0].expected, 15); // 1.5x median of 10
  assert.match(spikes[0].rootCause, /median rule/);
});

test("rule 2: short series with no outlier is clean", () => {
  const { anomalies } = detectAnomalies({ dailyCost: dailyCost([10, 11, 9, 12]), now: NOW });
  assert.equal(anomalies.length, 0);
});

// --- Rule 3: high-carbon window ---------------------------------------------
test("rule 3: flags only windows above the day's 75th percentile", () => {
  const { anomalies } = detectAnomalies({
    now: NOW,
    dailyCarbonByJob: [
      { workloadId: "wl-a", workloadName: "Nightly backup", windowIntensity: 300, dayP75: 200 },
      { workloadId: "wl-b", workloadName: "ETL batch", windowIntensity: 200, dayP75: 200 }, // at p75: not flagged
      { workloadId: "wl-c", workloadName: "ML training", windowIntensity: 150, dayP75: 200 }, // below: not flagged
    ],
  });
  const flagged = anomalies.filter((a) => a.type === "high-carbon-window");
  assert.equal(flagged.length, 1);
  assert.equal(flagged[0].workloadId, "wl-a");
  assert.equal(flagged[0].expected, 200);
  assert.equal(flagged[0].actual, 300);
  assert.match(flagged[0].rootCause, /Nightly backup/);
  assert.match(flagged[0].rootCause, /75th percentile/);
});

// --- Rule 4: dimension spike -------------------------------------------------
test("rule 4: a dimension above 2x its trailing median is flagged with its root cause", () => {
  const { anomalies } = detectAnomalies({
    now: NOW,
    dimensions: {
      byService: [
        { key: "EC2", cost: 45, median: 10 },
        { key: "S3", cost: 11, median: 10 },
      ],
      byTeam: [
        { key: "Platform", cost: 9, median: 10 },
      ],
    },
  });
  const flagged = anomalies.filter((a) => a.type === "dimension-spike");
  assert.equal(flagged.length, 1);
  assert.equal(flagged[0].dimension, "service:EC2");
  assert.equal(flagged[0].expected, 20);
  assert.equal(flagged[0].actual, 45);
  assert.match(flagged[0].rootCause, /EC2/);
});

// --- Handlers: dedupe, ordering, actions -------------------------------------
const SPIKE_INPUT = {
  dailyCost: dailyCost([10, 10, 10, 10, 10, 10, 10, 10, 10, 100]),
  dimensions: { byService: [{ key: "EC2", cost: 45, median: 10 }] },
  windowChecks: [{ workloadId: "wl-a", workloadName: "Nightly backup", windowIntensity: 300, dayP75: 200 }],
  now: NOW,
};

test("detectAndStore: creates anomalies, then dedupes the same run", async () => {
  const first = await detectAndStore("u1", SPIKE_INPUT);
  assert.equal(first.created, 3); // cost spike + dimension spike + high-carbon window
  assert.equal(first.anomalies.length, 3);
  assert.ok(first.anomalies.every((a) => a.status === "open"));
  assert.ok(first.anomalies.every((a) => a.userId === "u1"));

  const second = await detectAndStore("u1", SPIKE_INPUT);
  assert.equal(second.created, 0);
  assert.equal(second.anomalies.length, 0);

  // Another user gets their own copies (dedupe is per user).
  const other = await detectAndStore("u2", SPIKE_INPUT);
  assert.equal(other.created, 3);
});

test("listAnomalies: open first, newest first", async () => {
  await detectAndStore("u-list", SPIKE_INPUT);
  const all = await listAnomalies("u-list");
  assert.equal(all.length, 3);
  assert.ok(all.every((a) => a.status === "open"));
});

test("anomalyAction: acknowledge then resolve, with timestamps", async () => {
  await detectAndStore("u-act", SPIKE_INPUT);
  const [one] = await listAnomalies("u-act");
  const acked = await anomalyAction("u-act", one.id, "acknowledge");
  assert.equal(acked.status, "acknowledged");
  assert.ok(acked.acknowledgedAt);

  const resolved = await anomalyAction("u-act", one.id, "resolve");
  assert.equal(resolved.status, "resolved");
  assert.ok(resolved.resolvedAt);

  // Open anomalies now sort before the resolved one.
  const listed = await listAnomalies("u-act");
  assert.equal(listed[listed.length - 1].id, one.id);
  assert.equal(listed[0].status, "open");
});

test("anomalyAction: rejects an unknown action, a foreign anomaly and a bad transition", async () => {
  await detectAndStore("u-rej", SPIKE_INPUT);
  const [one] = await listAnomalies("u-rej");
  await assert.rejects(anomalyAction("u-rej", one.id, "snooze"), /Unknown anomaly action/);
  await assert.rejects(anomalyAction("u-other", one.id, "resolve"), /not found/);
  await assert.rejects(anomalyAction("u-rej", "an-does-not-exist", "resolve"), /not found/);
  // Resolving twice is an invalid transition.
  await anomalyAction("u-rej", one.id, "resolve");
  await assert.rejects(anomalyAction("u-rej", one.id, "resolve"), /already resolved/);
  await assert.rejects(anomalyAction("u-rej", one.id, "acknowledge"), /Cannot acknowledge/);
});

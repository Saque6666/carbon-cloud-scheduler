// Methodology + reconciliation tests — node:test + node:assert only.
// Uses an isolated temp data dir (CARBONSHIFT_DATA_DIR) so tests never
// touch real local data. The AWS fetch is stubbed through the injected
// `fetchAws` option; no AWS account exists, so no live AWS call is made.

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "carbonshift-methodology-test-"));
process.env.CARBONSHIFT_DATA_DIR = tmpDir;

// No AWS credentials in this process: the connected-path tests inject a
// stub fetch, and isAwsConnected() must see credentials, so set dummy ones
// (they are never sent anywhere — fetchAws is stubbed).
process.env.AWS_ACCESS_KEY_ID = "AKIDEXAMPLE";
process.env.AWS_SECRET_ACCESS_KEY = "wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY";

const { METHODOLOGY, sciPerJob, sciPerComputeHour } = await import("../src/methodology.mjs");
const { methodologyDoc, reconciliation, monthPeriod, carbonshiftTotalKg } = await import(
  "../src/api-methodology.mjs"
);
const { readCollection, writeCollection } = await import("../src/store.mjs");

after(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

const USER = "u-methodology-test";

// --- Methodology document completeness ---------------------------------------

test("METHODOLOGY is version 2.0.0, dated 2026-12-29", () => {
  assert.equal(METHODOLOGY.version, "2.0.0");
  assert.equal(METHODOLOGY.date, "2026-12-29");
});

test("METHODOLOGY documents the cost, energy and operational-CO2e formulae exactly as implemented", () => {
  assert.match(METHODOLOGY.formula.cost.formula, /durationHours × computeUnits × pricePerHour/);
  assert.match(METHODOLOGY.formula.cost.description, /real AWS on-demand price/);
  assert.equal(METHODOLOGY.formula.energy.kwhPerComputeHour, 0.4);
  assert.match(METHODOLOGY.formula.energy.formula, /0\.4 kWh per compute-hour/);
  assert.match(METHODOLOGY.formula.operationalCo2e.formula, /energyKwh × gridIntensityGPerKwh/);
});

test("METHODOLOGY states every required limitation honestly", () => {
  // PUE: no separate multiplier.
  assert.equal(METHODOLOGY.pue.applied, false);
  assert.equal(METHODOLOGY.pue.multiplier, null);
  assert.match(METHODOLOGY.pue.statement, /No separate PUE/);
  // Utilisation: user-declared, not measured.
  assert.equal(METHODOLOGY.utilisation.source, "user-declared compute units");
  assert.match(METHODOLOGY.utilisation.statement, /NOT measured/);
  // Grid sources: NESO UK, RTE France, Electricity Maps key-gated.
  const providers = METHODOLOGY.gridSources.map((g) => g.provider).join(" ");
  assert.match(providers, /NESO/);
  assert.match(providers, /RTE/);
  assert.match(providers, /Electricity Maps/);
  assert.match(METHODOLOGY.gridSources[2].detail, /ONLY when ELECTRICITYMAPS_API_KEY/);
  // LBM only; MBM not reported.
  assert.equal(METHODOLOGY.locationVsMarketBased.reported, "location-based (LBM) only");
  assert.equal(METHODOLOGY.locationVsMarketBased.marketBasedReported, false);
  // Embodied carbon excluded.
  assert.equal(METHODOLOGY.embodiedCarbon.included, false);
  assert.match(METHODOLOGY.embodiedCarbon.statement, /EXCLUDED/);
  // Average vs marginal: average only; WattTime marginal needs a paid plan.
  assert.equal(METHODOLOGY.averageVsMarginal.schedulingBasis, "average grid intensity");
  assert.equal(METHODOLOGY.averageVsMarginal.marginalAvailable, false);
  assert.match(METHODOLOGY.averageVsMarginal.statement, /WattTime/);
  assert.match(METHODOLOGY.averageVsMarginal.statement, /paid Pro/);
  // SCI standard + restatement + freshness + reconciliation.
  assert.match(METHODOLOGY.sci.standard, /ISO\/IEC 21031:2024/);
  assert.equal(METHODOLOGY.restatementPolicy.versioned, true);
  assert.match(METHODOLOGY.restatementPolicy.statement, /recomputed/);
  assert.ok(METHODOLOGY.dataFreshness.awsSustainability);
  assert.equal(METHODOLOGY.reconciliation.emissionsType, "TOTAL_LBM_CARBON_EMISSIONS");
  assert.ok(METHODOLOGY.reconciliation.knownVarianceCauses.length >= 3);
  assert.match(METHODOLOGY.reconciliation.knownVarianceCauses[0], /scheduled workloads only/);
});

test("METHODOLOGY Green Score is the baseline-anchored 50/50 formula", () => {
  assert.deepEqual(METHODOLOGY.greenScore.weights, { cost: 0.5, carbon: 0.5 });
  assert.match(METHODOLOGY.greenScore.formula, /0\.5 × costScore\/100 \+ 0\.5 × carbonScore\/100/);
  assert.match(METHODOLOGY.greenScore.baseline, /Running the job now/);
  assert.match(METHODOLOGY.greenScore.definition, /running the job NOW/);
});

test("methodologyDoc returns the METHODOLOGY object", async () => {
  const doc = await methodologyDoc();
  assert.equal(doc.version, "2.0.0");
  assert.equal(doc, METHODOLOGY);
});

// --- SCI math -----------------------------------------------------------------

test("sciPerJob is the job's CO2e in gCO2e (R = 1 job)", () => {
  assert.equal(sciPerJob(456), 456);
  assert.equal(sciPerJob(0), 0);
});

test("sciPerComputeHour divides by duration × compute units", () => {
  assert.equal(sciPerComputeHour(456, 2, 1), 228);
  assert.equal(sciPerComputeHour(456, 2, 2), 114);
  // With the v2.0.0 energy model this equals 0.4 × grid intensity:
  // 0.4 kWh/compute-hour × 250 gCO2/kWh = 100 gCO2e per compute-hour.
  assert.equal(sciPerComputeHour(0.4 * 250 * 3, 3, 1), 100);
});

test("SCI helpers reject invalid inputs", () => {
  assert.throws(() => sciPerJob(-1), /co2G/);
  assert.throws(() => sciPerComputeHour(100, 0, 1), /durationHours/);
  assert.throws(() => sciPerComputeHour(100, 2, 0), /computeUnits/);
  assert.throws(() => sciPerComputeHour(100, 2, -1), /computeUnits/);
});

// --- Period handling ------------------------------------------------------------

test("monthPeriod normalises YYYY-MM and { start, end }", () => {
  const dec = monthPeriod("2026-12");
  assert.equal(dec.period, "2026-12");
  assert.equal(dec.start, "2026-12-01T00:00:00.000Z");
  assert.equal(dec.end, "2026-12-31T23:59:59.999Z");
  const feb = monthPeriod("2027-02");
  assert.equal(feb.end, "2027-02-28T23:59:59.999Z");
  assert.throws(() => monthPeriod("2026-13"), /valid month/);
  assert.throws(() => monthPeriod("December"), /YYYY-MM/);
});

// --- Reconciliation ---------------------------------------------------------------

async function seedStore({ connections, workloads, billing, billingmeta }) {
  if (connections !== undefined) await writeCollection("connections", { [USER]: connections });
  if (workloads !== undefined) await writeCollection("workloads", workloads);
  if (billing !== undefined) await writeCollection("billing", billing);
  if (billingmeta !== undefined) await writeCollection("billingmeta", { [USER]: billingmeta });
}

test("reconciliation returns connected:false with the connect note when no AWS account is connected", async () => {
  await seedStore({ connections: {}, workloads: {}, billing: {}, billingmeta: {} });
  const out = await reconciliation(USER, "2026-12");
  assert.equal(out.connected, false);
  assert.equal(out.source, "aws-sustainability");
  assert.equal(out.period, "2026-12");
  assert.equal(out.carbonshiftKg, null);
  assert.equal(out.awsKg, null);
  assert.equal(out.varianceKg, null);
  assert.equal(out.variancePct, null);
  assert.equal(out.varianceExplained, null);
  assert.equal(
    out.note,
    "Connect your AWS account (Connections) to reconcile CarbonShift estimates against AWS-reported emissions."
  );
  assert.ok(out.asOf);
});

test("reconciliation returns connected:false when the connection record is not 'connected'", async () => {
  await seedStore({
    connections: { aws: { status: "pending", note: "role not yet created" } },
    workloads: {},
    billing: {},
    billingmeta: {},
  });
  const out = await reconciliation(USER, "2026-12");
  assert.equal(out.connected, false);
});

test("carbonshiftTotalKg sums scheduled/completed workloads in-period only", () => {
  const workloads = {
    w1: { userId: USER, status: "completed", co2ScheduledG: 5000, scheduledWindow: { startISO: "2026-12-10T12:00:00Z" } },
    w2: { userId: USER, status: "scheduled", co2ScheduledG: 3000, scheduledWindow: { startISO: "2026-12-20T12:00:00Z" } },
    w3: { userId: USER, status: "queued", co2ScheduledG: 9999, scheduledWindow: { startISO: "2026-12-05T12:00:00Z" } },
    w4: { userId: USER, status: "completed", co2ScheduledG: 7000, scheduledWindow: { startISO: "2026-11-30T12:00:00Z" } },
    w5: { userId: "other-user", status: "completed", co2ScheduledG: 8000, scheduledWindow: { startISO: "2026-12-10T12:00:00Z" } },
  };
  const totals = carbonshiftTotalKg(
    workloads,
    {},
    USER,
    new Date("2026-12-01T00:00:00Z").getTime(),
    new Date("2026-12-31T23:59:59.999Z").getTime()
  );
  assert.equal(totals.workloadKg, 8);
  assert.equal(totals.billingKg, 0);
  assert.equal(totals.totalKg, 8);
});

test("carbonshiftTotalKg adds billing-derived carbon only where billing lines carry it", () => {
  const billing = {
    b1: { userId: USER, date: "2026-12-15T00:00:00Z", co2Kg: 2.5 },
    b2: { userId: USER, date: "2026-12-16T00:00:00Z", co2G: 500 },
    b3: { userId: USER, date: "2026-12-17T00:00:00Z", costUsd: 10 },
    b4: { userId: USER, date: "2026-11-15T00:00:00Z", co2Kg: 100 },
  };
  const totals = carbonshiftTotalKg(
    {},
    billing,
    USER,
    new Date("2026-12-01T00:00:00Z").getTime(),
    new Date("2026-12-31T23:59:59.999Z").getTime()
  );
  assert.equal(totals.billingKg, 3);
  assert.equal(totals.billingLinesWithCarbon, 2);
});

test("reconciliation computes variance against the AWS total and explains it", async () => {
  await seedStore({
    connections: { aws: { status: "connected", roleArn: "arn:aws:iam::123456789012:role/CarbonShiftReadOnly" } },
    workloads: {
      w1: { userId: USER, status: "completed", co2ScheduledG: 5000, scheduledWindow: { startISO: "2026-12-10T12:00:00Z" } },
      w2: { userId: USER, status: "scheduled", co2ScheduledG: 3000, scheduledWindow: { startISO: "2026-12-20T12:00:00Z" } },
    },
    billing: {},
    billingmeta: {},
  });
  let fetchCalls = 0;
  const fetchAws = async ({ startDate, endDate }) => {
    fetchCalls += 1;
    assert.equal(startDate, "2026-12-01T00:00:00.000Z");
    assert.equal(endDate, "2026-12-31T23:59:59.999Z");
    return { kg: 12.5, mtco2e: 0.0125 };
  };
  const out = await reconciliation(USER, "2026-12", { fetchAws });
  assert.equal(out.connected, true);
  assert.equal(out.source, "aws-sustainability");
  assert.equal(out.period, "2026-12");
  assert.equal(out.carbonshiftKg, 8);
  assert.equal(out.workloadKg, 8);
  assert.equal(out.billingKg, 0);
  assert.equal(out.awsKg, 12.5);
  assert.equal(out.varianceKg, -4.5);
  assert.equal(out.variancePct, -36);
  assert.match(out.varianceExplained, /CarbonShift covers scheduled workloads only; AWS covers the whole account/);
  assert.match(out.varianceExplained, /billing-derived carbon is 0 kg/);
  assert.equal(out.methodologyVersion, "2.0.0");
  assert.match(out.note, /location-based \(LBM\) against LBM/);
  assert.equal(fetchCalls, 1);

  // Second call in the same period reuses the cached AWS total (billingmeta awsCarbon).
  const cached = await reconciliation(USER, "2026-12", { fetchAws });
  assert.equal(cached.awsKg, 12.5);
  assert.equal(cached.varianceKg, -4.5);
  assert.equal(fetchCalls, 1);
  const meta = await readCollection("billingmeta");
  assert.equal(meta[USER].awsCarbon.period, "2026-12");
  assert.equal(meta[USER].awsCarbon.kg, 12.5);
  assert.ok(meta[USER].awsCarbon.fetchedAt);
});

test("reconciliation re-fetches when the cached AWS total is for another period", async () => {
  await seedStore({
    connections: { aws: { status: "connected" } },
    workloads: {},
    billing: {},
    billingmeta: { awsCarbon: { period: "2026-11", kg: 9, fetchedAt: new Date().toISOString() } },
  });
  let fetchCalls = 0;
  const out = await reconciliation(USER, "2026-12", {
    fetchAws: async () => {
      fetchCalls += 1;
      return { kg: 4 };
    },
  });
  assert.equal(fetchCalls, 1);
  assert.equal(out.awsKg, 4);
  assert.equal(out.carbonshiftKg, 0);
  assert.equal(out.varianceKg, -4);
  assert.equal(out.variancePct, -100);
});

test("reconciliation with a zero AWS total reports variancePct null, not a divide-by-zero", async () => {
  await seedStore({
    connections: { aws: { status: "connected" } },
    workloads: {
      w1: { userId: USER, status: "completed", co2ScheduledG: 1000, scheduledWindow: { startISO: "2026-12-10T12:00:00Z" } },
    },
    billing: {},
    billingmeta: {},
  });
  const out = await reconciliation(USER, "2026-12", { fetchAws: async () => ({ kg: 0 }) });
  assert.equal(out.varianceKg, 1);
  assert.equal(out.variancePct, null);
});

// Methodology + reconciliation API handlers (M2/M3).
//
// Exported async functions the coordinator wires to routes in
// src/server.mjs (this file owns no routing and no HTTP):
//   GET  /api/methodology            -> methodologyDoc()
//   GET  /api/reconciliation?period=YYYY-MM -> reconciliation(userId, period)
//
// Storage goes through readCollection/writeCollection from ./store.mjs.
// The AWS monthly total is cached in billingmeta as
//   billingmeta[userId].awsCarbon = { period, kg, fetchedAt }
// and re-fetched via src/sustainability.mjs when stale or missing.
//
// No AWS account is connected yet, so the connected path is ready-to-
// connect: it is exercised in tests with an injected fetch stub, and in
// production it throws NOT_CONNECTED (no credentials) until an AWS
// account is connected.

import { readCollection, writeCollection } from "./store.mjs";
import { METHODOLOGY, METHODOLOGY_VERSION } from "./methodology.mjs";
import {
  getEstimatedCarbonEmissions,
  isAwsConnected,
  NOT_CONNECTED_MESSAGE,
} from "./sustainability.mjs";

export const RECONCILIATION_SOURCE = "aws-sustainability";
// Cached AWS monthly totals are re-fetched when older than this.
export const AWS_CARBON_CACHE_TTL_MS = 24 * 3600_000;

export const NOT_CONNECTED_NOTE =
  "Connect your AWS account (Connections) to reconcile CarbonShift estimates against AWS-reported emissions.";

// --- Methodology ---------------------------------------------------------------
export async function methodologyDoc() {
  return METHODOLOGY;
}

// --- Period handling -----------------------------------------------------------
// Accepts "YYYY-MM", { start, end } ISO strings, or undefined (current
// UTC month). Returns { period: "YYYY-MM", start: ISO, end: ISO } where
// [start, end] covers the whole calendar month (end is the last
// millisecond of the month, so the AWS TimePeriod includes the month's
// start and the workload filter is inclusive).
export function monthPeriod(period) {
  if (period === undefined || period === null) {
    const now = new Date();
    return monthPeriod(`${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}`);
  }
  if (typeof period === "string") {
    const m = /^(\d{4})-(\d{2})$/.exec(period);
    if (!m) throw new Error('period must be "YYYY-MM" or { start, end }');
    const year = Number(m[1]);
    const month = Number(m[2]);
    if (month < 1 || month > 12) throw new Error('period must be "YYYY-MM" with a valid month');
    const start = new Date(Date.UTC(year, month - 1, 1));
    const end = new Date(Date.UTC(year, month, 1) - 1);
    return { period, start: start.toISOString(), end: end.toISOString() };
  }
  if (typeof period === "object" && period.start && period.end) {
    const start = new Date(period.start);
    const end = new Date(period.end);
    if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) {
      throw new Error("period start/end must be valid ISO date-time strings");
    }
    return {
      period: `${start.getUTCFullYear()}-${String(start.getUTCMonth() + 1).padStart(2, "0")}`,
      start: start.toISOString(),
      end: end.toISOString(),
    };
  }
  throw new Error('period must be "YYYY-MM" or { start, end }');
}

function round2(n) {
  return Math.round(n * 100) / 100;
}

// CarbonShift's own estimate for a period: scheduled/completed workloads
// whose scheduled window starts inside the period (co2ScheduledG, in
// grams, converted to kg) plus billing-derived carbon where the billing
// collection carries it. Billing (CUR/FOCUS) lines are summed only when
// they carry a carbon field (co2Kg, carbonKg or co2G) and a date inside
// the period; when no billing line carries carbon, billingKg is 0 and the
// variance note says so — billing carbon is never invented.
export function carbonshiftTotalKg(workloads, billingLines, userId, startMs, endMs) {
  let workloadKg = 0;
  for (const w of Object.values(workloads || {})) {
    if (w.userId !== userId) continue;
    if (!["scheduled", "completed"].includes(w.status)) continue;
    if (typeof w.co2ScheduledG !== "number") continue;
    const when = w.scheduledWindow?.startISO
      ? new Date(w.scheduledWindow.startISO).getTime()
      : new Date(w.createdAt).getTime();
    if (Number.isNaN(when) || when < startMs || when > endMs) continue;
    workloadKg += w.co2ScheduledG / 1000;
  }
  let billingKg = 0;
  let billingLinesWithCarbon = 0;
  for (const line of Object.values(billingLines || {})) {
    if (line.userId && line.userId !== userId) continue;
    const co2Kg =
      typeof line.co2Kg === "number" ? line.co2Kg
      : typeof line.carbonKg === "number" ? line.carbonKg
      : typeof line.co2G === "number" ? line.co2G / 1000
      : null;
    if (co2Kg === null) continue;
    const when = line.date ? new Date(line.date).getTime()
      : line.start ? new Date(line.start).getTime()
      : line.periodStart ? new Date(line.periodStart).getTime()
      : NaN;
    if (!Number.isNaN(when) && (when < startMs || when > endMs)) continue;
    billingKg += co2Kg;
    billingLinesWithCarbon += 1;
  }
  return {
    workloadKg: round2(workloadKg),
    billingKg: round2(billingKg),
    billingLinesWithCarbon,
    totalKg: round2(workloadKg + billingKg),
  };
}

// --- Reconciliation --------------------------------------------------------------
// Returns { connected, source, period, carbonshiftKg, awsKg, varianceKg,
// variancePct, varianceExplained, asOf, note }.
//
// Not connected (no AWS connection record, or no AWS credentials): the
// carbon fields are null and `note` says to connect the account — no AWS
// figure is invented. `options.fetchAws` (default
// getEstimatedCarbonEmissions) and `options.now` are injectable for tests.
export async function reconciliation(userId, period, options = {}) {
  const { period: periodLabel, start, end } = monthPeriod(period);
  const asOf = new Date().toISOString();
  const fetchAws = options.fetchAws || getEstimatedCarbonEmissions;
  const nowMs = options.now ? new Date(options.now).getTime() : Date.now();

  const connections = await readCollection("connections");
  const awsConnection = connections[userId]?.aws;
  const connectedRecord = awsConnection && awsConnection.status === "connected";
  if (!connectedRecord || !isAwsConnected()) {
    return {
      connected: false,
      source: RECONCILIATION_SOURCE,
      period: periodLabel,
      carbonshiftKg: null,
      awsKg: null,
      varianceKg: null,
      variancePct: null,
      varianceExplained: null,
      asOf,
      note: NOT_CONNECTED_NOTE,
    };
  }

  // AWS monthly total: cached in billingmeta as awsCarbon { period, kg,
  // fetchedAt }; fetch via the Sustainability API when stale or missing.
  const billingmeta = await readCollection("billingmeta");
  const myMeta = billingmeta[userId] || {};
  let awsCarbon = myMeta.awsCarbon;
  const cacheFresh =
    awsCarbon &&
    awsCarbon.period === periodLabel &&
    typeof awsCarbon.kg === "number" &&
    awsCarbon.fetchedAt &&
    nowMs - new Date(awsCarbon.fetchedAt).getTime() < AWS_CARBON_CACHE_TTL_MS;
  if (!cacheFresh) {
    let aws;
    try {
      aws = await fetchAws({ startDate: start, endDate: end });
    } catch (err) {
      if (err && err.code === "NOT_CONNECTED") {
        return {
          connected: false,
          source: RECONCILIATION_SOURCE,
          period: periodLabel,
          carbonshiftKg: null,
          awsKg: null,
          varianceKg: null,
          variancePct: null,
          varianceExplained: null,
          asOf,
          note: `${NOT_CONNECTED_MESSAGE}. ${NOT_CONNECTED_NOTE}`,
        };
      }
      throw err;
    }
    awsCarbon = { period: periodLabel, kg: round2(aws.kg), fetchedAt: new Date().toISOString() };
    billingmeta[userId] = { ...myMeta, awsCarbon };
    await writeCollection("billingmeta", billingmeta);
  }

  const [workloads, billing] = await Promise.all([
    readCollection("workloads"),
    readCollection("billing"),
  ]);
  const totals = carbonshiftTotalKg(
    workloads,
    billing,
    userId,
    new Date(start).getTime(),
    new Date(end).getTime()
  );
  const awsKg = round2(awsCarbon.kg);
  const varianceKg = round2(totals.totalKg - awsKg);
  const variancePct = awsKg > 0 ? round2((varianceKg / awsKg) * 100) : null;

  const varianceExplained =
    "CarbonShift covers scheduled workloads only; AWS covers the whole account " +
    "(all services, regions and untracked usage), so the AWS total is expected to be " +
    "higher. CarbonShift uses live average grid intensity at schedule time; AWS reports " +
    "monthly modelled estimates (methodology v3.0.x) with ~15–21 days latency. " +
    "Embodied carbon is excluded from CarbonShift and included in AWS Scope 3. " +
    "CarbonShift intensity is the start-hour value held flat for the run; AWS allocates " +
    "hourly machine power against hourly grid factors. " +
    (totals.billingLinesWithCarbon > 0
      ? `Billing-derived carbon is included (${totals.billingKg} kg from ${totals.billingLinesWithCarbon} billing line(s)).`
      : "No billing line carried carbon for this period, so billing-derived carbon is 0 kg — billing carbon is not estimated.");

  return {
    connected: true,
    source: RECONCILIATION_SOURCE,
    period: periodLabel,
    carbonshiftKg: totals.totalKg,
    workloadKg: totals.workloadKg,
    billingKg: totals.billingKg,
    awsKg,
    varianceKg,
    variancePct,
    varianceExplained,
    asOf,
    methodologyVersion: METHODOLOGY_VERSION,
    note:
      "Comparison is location-based (LBM) against LBM: CarbonShift's scheduled-workload " +
      "total (methodology v" + METHODOLOGY_VERSION + ") vs AWS Sustainability " +
      "TOTAL_LBM_CARBON_EMISSIONS (MTCO2e, converted to kg) for the same month.",
  };
}

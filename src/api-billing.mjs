// CarbonShift billing API handlers (M1, M4).
//
// Exported async handler functions for the coordinator (src/server.mjs) to
// wire to routes. Persistence is readCollection / writeCollection from
// src/store.mjs only — this module never imports server.mjs.
//
// Store layout (already wired in store.mjs):
//   "billing"     map doc: { [lineId]: billingLine } (line carries userId)
//   "billingmeta" single doc: { [userId]: { lastImportAt, lastSource,
//                 linesCount, invoiceMonth, invoiceTotalUsd,
//                 reconciledDiffUsd, reconciled, reconciledAt } }
//
// Endpoint contract (routes are wired by the coordinator):
//   POST /api/billing/upload
//     body { filename, csv, invoiceTotalUsd? }  (invoiceTotalUsd optional:
//     the provider invoice total for the month, used for reconciliation)
//     -> 200 { imported, skipped, linesCount, invoiceMonth, totalUsd, freshness }
//     -> 400 on empty file / unrecognised headers (clear message)
//   GET /api/billing/summary?period=YYYY-MM
//     -> 200 { period, totals {billed, effective, list},
//              byService, byRegion, byTeam, byProject — ARRAYS of
//              {name, cost, pct} (share of billed), sorted desc,
//              unallocated {cost, pct}, coveragePct, freshness,
//              invoice {total, diffUsd, reconciled} }
//   GET /api/billing/lines?period=&team=&region=&service=&limit=&offset=
//     -> 200 { lines, total, limit, offset, period }
//   GET /api/billing/export?period=&team=&region=&service=
//     -> 200 text/csv (comment line: methodology + factor note, then header + rows)
//   GET /api/billing/allocation
//     -> 200 { byTeam, byProject, byTag — ARRAYS of
//              {name, cost, billedUsd, workloadUsd, pct} sorted desc,
//              unallocated {billedUsd, workloadUsd, totalUsd, cost, pct},
//              totals {billedUsd, workloadUsd, totalUsd,
//              allocatedUsd}, coveragePct, lineCount, workloadCount }

import { readCollection, writeCollection } from "./store.mjs";
import {
  parseBillingCsv,
  reconcile,
  summarizeLines,
  allocateCosts,
  billingLinesToCsv,
  freshnessFromMeta,
  round2,
  allocationFields,
} from "./billing.mjs";

export { allocationFields };

function err(message, status = 400) {
  return Object.assign(new Error(message), { status });
}

async function ownLines(userId) {
  const all = await readCollection("billing");
  return Object.values(all).filter((l) => l.userId === userId);
}

async function ownMeta(userId) {
  const all = await readCollection("billingmeta");
  return all[userId] || {};
}

async function saveMeta(userId, meta) {
  const all = await readCollection("billingmeta");
  all[userId] = meta;
  await writeCollection("billingmeta", all);
}

function latestPeriod(lines) {
  const periods = [...new Set(lines.map((l) => l.billingPeriod).filter(Boolean))];
  return periods.sort().pop() || null;
}

function monthTotal(lines, period) {
  return round2(
    lines.filter((l) => l.billingPeriod === period).reduce((s, l) => s + (l.billedCost || 0), 0),
  );
}

// POST /api/billing/upload — parse, validate, dedupe, store, update meta.
// Dedupe key: line id = stable hash of billingPeriod+resourceId+service+
// chargeCategory (see billingLineId). Re-importing the same file imports 0
// and skips every line. Returns the file's own billed total as totalUsd.
export async function uploadBilling({ filename, csv, invoiceTotalUsd } = {}, userId) {
  if (!userId) throw err("Authentication required", 401);
  if (!csv || !String(csv).trim()) throw err("No billing file provided: upload a CUR or FOCUS 1.2 CSV");
  let parsed;
  try {
    parsed = parseBillingCsv(csv);
  } catch (e) {
    throw err(e.message, 400);
  }
  const existing = await readCollection("billing");
  let imported = 0;
  let skipped = parsed.skipped;
  for (const line of parsed.lines) {
    // Map key is namespaced per user: the local/Blob store holds every
    // user's lines in one file, while Firestore holds one map doc per user.
    // (The line object itself still carries its plain stable id.)
    const key = `${userId}:${line.id}`;
    if (existing[key]) {
      skipped += 1;
      continue;
    }
    existing[key] = { ...line, userId };
    imported += 1;
  }
  await writeCollection("billing", existing);

  const mine = Object.values(existing).filter((l) => l.userId === userId);
  const invoiceMonth = latestPeriod(parsed.lines) || latestPeriod(mine);
  const totalUsd = round2(parsed.lines.reduce((s, l) => s + (l.billedCost || 0), 0));
  const prevMeta = await ownMeta(userId);
  const meta = {
    ...prevMeta,
    lastImportAt: new Date().toISOString(),
    lastSource: filename || "upload",
    linesCount: mine.length,
    invoiceMonth: invoiceMonth || prevMeta.invoiceMonth || null,
  };
  // Reconciliation: only when an invoice total is supplied (this upload, or
  // a previous upload for the same month). diff = ingested − invoice total.
  const invoiceTotal =
    invoiceTotalUsd !== undefined && invoiceTotalUsd !== null
      ? Number(invoiceTotalUsd)
      : (meta.invoiceMonth && meta.invoiceMonth === prevMeta.invoiceMonth
          ? prevMeta.invoiceTotalUsd
          : null);
  if (invoiceTotal !== null && Number.isFinite(invoiceTotal) && meta.invoiceMonth) {
    const rec = reconcile(mine.filter((l) => l.billingPeriod === meta.invoiceMonth), invoiceTotal);
    meta.invoiceTotalUsd = rec.invoiceTotalUsd;
    meta.reconciledDiffUsd = rec.diffUsd;
    meta.reconciled = rec.reconciled;
    meta.reconciledAt = new Date().toISOString();
  } else {
    meta.invoiceTotalUsd = null;
    meta.reconciledDiffUsd = null;
    meta.reconciled = false;
    meta.reconciledAt = null;
  }
  await saveMeta(userId, meta);
  return {
    imported,
    skipped,
    linesCount: mine.length,
    invoiceMonth: meta.invoiceMonth,
    totalUsd,
    freshness: freshnessFromMeta(meta),
  };
}

// GET /api/billing/summary?period=YYYY-MM
export async function billingSummary(userId, period) {
  if (!userId) throw err("Authentication required", 401);
  const [lines, meta] = await Promise.all([ownLines(userId), ownMeta(userId)]);
  const resolvedPeriod = period || meta.invoiceMonth || latestPeriod(lines);
  const inPeriod = resolvedPeriod ? lines.filter((l) => l.billingPeriod === resolvedPeriod) : [];
  const summary = summarizeLines(inPeriod, meta);
  const invoice =
    meta.invoiceMonth === resolvedPeriod && meta.invoiceTotalUsd !== null && meta.invoiceTotalUsd !== undefined
      ? {
          total: meta.invoiceTotalUsd,
          diffUsd: meta.reconciledDiffUsd ?? null,
          reconciled: Boolean(meta.reconciled),
        }
      : { total: null, diffUsd: null, reconciled: false };
  return {
    period: resolvedPeriod,
    totals: summary.totals,
    byService: summary.byService,
    byRegion: summary.byRegion,
    byTeam: summary.byTeam,
    byProject: summary.byProject,
    unallocated: summary.unallocated,
    coveragePct: summary.coveragePct,
    freshness: summary.freshness,
    invoice,
  };
}

function filterLines(lines, { period, team, region, service } = {}) {
  return lines
    .filter((l) => !period || l.billingPeriod === period)
    .filter((l) => !team || l.team === team)
    .filter((l) => !region || l.region === region)
    .filter((l) => !service || l.service === service)
    .sort((a, b) => (b.date || "").localeCompare(a.date || "") || a.id.localeCompare(b.id));
}

// GET /api/billing/lines?period=&team=&region=&service=&limit=&offset=
export async function billingLines(userId, { period, team, region, service, limit, offset } = {}) {
  if (!userId) throw err("Authentication required", 401);
  const lines = await ownLines(userId);
  const filtered = filterLines(lines, { period, team, region, service });
  const lim = Math.min(Math.max(Number(limit) || 50, 1), 500);
  const off = Math.max(Number(offset) || 0, 0);
  return {
    lines: filtered.slice(off, off + lim),
    total: filtered.length,
    limit: lim,
    offset: off,
    period: period || null,
  };
}

// GET /api/billing/export?period=&team=&region=&service= — CSV string with
// a methodology + factor-note comment line, then header + rows.
export async function billingExportCsv(userId, filters = {}) {
  if (!userId) throw err("Authentication required", 401);
  const lines = await ownLines(userId);
  const filtered = filterLines(lines, filters);
  return billingLinesToCsv(filtered);
}

// GET /api/billing/allocation — billing lines + scheduled workload costs,
// grouped by team / project / tag; no-team items are unallocated.
export async function allocationSummary(userId) {
  if (!userId) throw err("Authentication required", 401);
  const [lines, allWorkloads] = await Promise.all([
    ownLines(userId),
    readCollection("workloads"),
  ]);
  const workloads = Object.values(allWorkloads).filter((w) => w.userId === userId);
  return allocateCosts(lines, workloads);
}

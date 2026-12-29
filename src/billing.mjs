// CarbonShift billing ingestion + allocation (M1, M4).
//
// Pure functions only — no store, no network, no env. The API handlers in
// src/api-billing.mjs call these and own persistence via readCollection /
// writeCollection. Real data only: costs come from the uploaded CUR / FOCUS
// file (or the Cost Explorer client in src/aws-client.mjs); nothing here
// invents a price, a cost, or usage.
//
// Methodology:
//   carbonshift-billing/1.0 — a billing line is one row of the provider's
//   bill. billedCost is what the provider charged (FOCUS BilledCost / CUR
//   lineItem/UnblendedCost). effectiveCost is the amortised / discounted
//   cost where the source provides it, listCost the undiscounted on-demand
//   price. Reconciliation: diffUsd = ingested billed total − invoice total,
//   reconciled when |diff| <= $0.01. Allocation: a line (or a scheduled
//   workload's costScheduled) with a team is allocated to that team; with
//   no team it is unallocated.

import { createHash } from "node:crypto";

export const METHODOLOGY_VERSION = "carbonshift-billing/1.0";
export const RECONCILE_TOLERANCE_USD = 0.01;
export const FRESHNESS_STALE_HOURS = 24;
export const FACTOR_NOTE =
  "Costs are as billed by the cloud provider (BilledCost / UnblendedCost); " +
  "EffectiveCost is the amortised cost where the source provides it, ListCost the undiscounted on-demand price. " +
  "No prices, costs, or usage are estimated or invented by CarbonShift.";

export function round2(n) {
  return Math.round((Number(n) || 0) * 100) / 100;
}

// --- CSV parsing -----------------------------------------------------------
// Minimal RFC-4180 reader: quoted fields, embedded commas/newlines, "" escapes.

export function parseCsv(text) {
  if (typeof text !== "string") throw new Error("Billing file must be CSV text");
  const rows = [];
  let row = [];
  let field = "";
  let inQuotes = false;
  let i = 0;
  const pushField = () => { row.push(field); field = ""; };
  const pushRow = () => { pushField(); rows.push(row); row = []; };
  while (i < text.length) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') { field += '"'; i += 2; }
        else { inQuotes = false; i += 1; }
      } else { field += ch; i += 1; }
    } else if (ch === '"') {
      inQuotes = true; i += 1;
    } else if (ch === ",") {
      pushField(); i += 1;
    } else if (ch === "\r") {
      if (text[i + 1] === "\n") i += 1;
      pushRow(); i += 1;
    } else if (ch === "\n") {
      pushRow(); i += 1;
    } else { field += ch; i += 1; }
  }
  if (inQuotes) throw new Error("Billing CSV has an unterminated quoted field");
  if (field !== "" || row.length > 0) pushRow();
  return rows.filter((r) => r.some((c) => String(c).trim() !== ""));
}

// --- Format detection ------------------------------------------------------

const FOCUS_REQUIRED = ["BilledCost", "ServiceName", "BillingPeriodStart"];
const CUR_REQUIRED = ["lineItem/UnblendedCost", "lineItem/ProductCode", "lineItem/UsageStartDate"];

export function detectBillingFormat(headers) {
  const set = new Set(headers.map((h) => String(h).trim()));
  const hasAll = (cols) => cols.every((c) => set.has(c));
  if (hasAll(FOCUS_REQUIRED)) return "focus";
  if (hasAll(CUR_REQUIRED)) return "cur";
  return null;
}

// --- Canonical line ----------------------------------------------------------

export function billingLineId({ billingPeriod, resourceId, service, chargeCategory }) {
  const key = [billingPeriod || "", resourceId || "", service || "", chargeCategory || ""].join("|");
  return createHash("sha256").update(key, "utf8").digest("hex").slice(0, 32);
}

function toNumber(raw) {
  if (raw === undefined || raw === null || String(raw).trim() === "") return null;
  const n = Number(String(raw).trim());
  return Number.isFinite(n) ? n : null;
}

function monthOf(dateStr) {
  const d = new Date(dateStr);
  if (Number.isNaN(d.getTime())) return null;
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

function parseTagsJson(raw) {
  if (!raw) return [];
  try {
    const obj = JSON.parse(raw);
    if (!obj || typeof obj !== "object") return [];
    return Object.entries(obj).map(([k, v]) => `${k}=${v}`);
  } catch {
    return [];
  }
}

function pickTeamProject(tags) {
  let team = null;
  let project = null;
  for (const t of tags) {
    const [k, ...rest] = t.split("=");
    const key = k.trim().toLowerCase();
    const value = rest.join("=").trim();
    if (key === "team" && value) team = value;
    if (key === "project" && value) project = value;
  }
  return { team, project };
}

function mapFocusRow(row, headers) {
  const get = (name) => {
    const idx = headers.indexOf(name);
    return idx === -1 ? "" : (row[idx] ?? "");
  };
  const dateRaw = get("ChargePeriodStart") || get("BillingPeriodStart");
  const billingPeriod = monthOf(get("BillingPeriodStart")) || monthOf(dateRaw);
  const tags = parseTagsJson(get("Tags"));
  const { team, project } = pickTeamProject(tags);
  return {
    date: dateRaw ? new Date(dateRaw).toISOString().slice(0, 10) : null,
    billingPeriod,
    service: String(get("ServiceName") || "").trim(),
    serviceCategory: String(get("ServiceCategory") || "").trim(),
    region: String(get("RegionId") || "").trim(),
    resourceId: String(get("ResourceId") || "").trim(),
    chargeCategory: String(get("ChargeCategory") || "").trim(),
    billedCost: toNumber(get("BilledCost")),
    effectiveCost: toNumber(get("EffectiveCost")),
    listCost: toNumber(get("ListCost")),
    currency: String(get("BillingCurrency") || "USD").trim() || "USD",
    team,
    project,
    tags,
  };
}

function mapCurRow(row, headers) {
  const get = (name) => {
    const idx = headers.indexOf(name);
    return idx === -1 ? "" : (row[idx] ?? "");
  };
  const tagEntries = [];
  for (let i = 0; i < headers.length; i++) {
    const h = headers[i];
    if (h.startsWith("resourceTags/user:")) {
      const key = h.slice("resourceTags/user:".length);
      const value = String(row[i] ?? "").trim();
      if (value) tagEntries.push(`${key}=${value}`);
    }
  }
  const { team, project } = pickTeamProject(tagEntries);
  const dateRaw = get("lineItem/UsageStartDate");
  const unblended = toNumber(get("lineItem/UnblendedCost"));
  const listRaw = toNumber(get("pricing/publicOnDemandCost"));
  return {
    date: dateRaw ? new Date(dateRaw).toISOString().slice(0, 10) : null,
    billingPeriod: monthOf(dateRaw),
    service: String(get("lineItem/ProductCode") || "").trim(),
    serviceCategory: String(get("product/productFamily") || get("product/servicecode") || "").trim(),
    region: String(get("product/regionCode") || "").trim(),
    resourceId: String(get("lineItem/ResourceId") || "").trim(),
    chargeCategory: String(get("lineItem/LineItemType") || "").trim(),
    billedCost: unblended,
    // CUR has no separate amortised cost column; the unblended cost is the
    // effective charge for the line.
    effectiveCost: unblended,
    listCost: listRaw ?? unblended,
    currency: String(get("lineItem/CurrencyCode") || "USD").trim() || "USD",
    team,
    project,
    tags: tagEntries,
  };
}

// Parse a CUR or FOCUS 1.2 CSV into canonical billing lines.
// Throws on empty input or unrecognised headers. Rows missing a service,
// a date, or a parseable billed cost are skipped (counted, not fatal).
export function parseBillingCsv(text) {
  if (!text || !String(text).trim()) throw new Error("Billing file is empty");
  const rows = parseCsv(String(text));
  if (rows.length < 2) throw new Error("Billing file has no data rows");
  const headers = rows[0].map((h) => String(h).trim());
  const format = detectBillingFormat(headers);
  if (!format) {
    throw new Error(
      `Unrecognised billing file: expected FOCUS 1.2 columns (BilledCost, ServiceName, BillingPeriodStart) ` +
      `or AWS CUR columns (lineItem/UnblendedCost, lineItem/ProductCode, lineItem/UsageStartDate); ` +
      `got: ${headers.join(", ")}`,
    );
  }
  const lines = [];
  let skipped = 0;
  for (const row of rows.slice(1)) {
    const mapped = format === "focus" ? mapFocusRow(row, headers) : mapCurRow(row, headers);
    if (!mapped.service || !mapped.date || !mapped.billingPeriod || mapped.billedCost === null) {
      skipped += 1;
      continue;
    }
    const line = {
      id: billingLineId(mapped),
      ...mapped,
      billedCost: round2(mapped.billedCost),
      effectiveCost: mapped.effectiveCost === null ? null : round2(mapped.effectiveCost),
      listCost: mapped.listCost === null ? null : round2(mapped.listCost),
    };
    lines.push(line);
  }
  return { format, lines, skipped };
}

// --- Reconciliation ----------------------------------------------------------
// diffUsd = ingested billed total − invoice total. Reconciled when the
// absolute difference is within one cent.

export function reconcile(lines, invoiceTotalUsd) {
  const ingestedUsd = round2(lines.reduce((s, l) => s + (l.billedCost || 0), 0));
  if (invoiceTotalUsd === null || invoiceTotalUsd === undefined) {
    return { ingestedUsd, invoiceTotalUsd: null, diffUsd: null, reconciled: false };
  }
  const invoice = round2(invoiceTotalUsd);
  const diffUsd = round2(ingestedUsd - invoice);
  return {
    ingestedUsd,
    invoiceTotalUsd: invoice,
    diffUsd,
    reconciled: Math.abs(diffUsd) <= RECONCILE_TOLERANCE_USD,
  };
}

// --- Summaries / allocation --------------------------------------------------

function sumBy(lines, keyFn) {
  const out = {};
  for (const l of lines) {
    const key = keyFn(l) || "";
    if (!key) continue;
    out[key] = round2((out[key] || 0) + (l.billedCost || 0));
  }
  const billed = round2(lines.reduce((s, l) => s + (l.billedCost || 0), 0));
  // Arrays, not maps: the frontend renders these with .map() — an object
  // here used to throw "rows.map is not a function" on the Explorer page.
  return Object.entries(out)
    .sort((a, b) => b[1] - a[1])
    .map(([name, cost]) => ({ name, cost, pct: billed > 0 ? round2((cost / billed) * 100) : 0 }));
}

function freshnessFromMeta(meta) {
  const lastImportAt = meta?.lastImportAt || null;
  if (!lastImportAt) return { status: "never", lastImportAt: null, lastSource: null, ageHours: null };
  const ageHours = Math.round(((Date.now() - new Date(lastImportAt).getTime()) / 3600_000) * 10) / 10;
  return {
    status: ageHours <= FRESHNESS_STALE_HOURS ? "fresh" : "stale",
    lastImportAt,
    lastSource: meta.lastSource || null,
    ageHours,
  };
}

export { freshnessFromMeta };

export function summarizeLines(lines, meta = {}) {
  const billed = round2(lines.reduce((s, l) => s + (l.billedCost || 0), 0));
  const effective = round2(lines.reduce((s, l) => s + (l.effectiveCost ?? l.billedCost ?? 0), 0));
  const list = round2(lines.reduce((s, l) => s + (l.listCost ?? l.billedCost ?? 0), 0));
  const unallocatedCost = round2(
    lines.filter((l) => !l.team).reduce((s, l) => s + (l.billedCost || 0), 0),
  );
  const allocatedCost = round2(billed - unallocatedCost);
  return {
    totals: { billed, effective, list },
    byService: sumBy(lines, (l) => l.service),
    byRegion: sumBy(lines, (l) => l.region),
    byTeam: sumBy(lines, (l) => l.team),
    byProject: sumBy(lines, (l) => l.project),
    unallocated: {
      cost: unallocatedCost,
      pct: billed > 0 ? round2((unallocatedCost / billed) * 100) : 0,
    },
    coveragePct: billed > 0 ? round2((allocatedCost / billed) * 100) : 100,
    freshness: freshnessFromMeta(meta),
  };
}

// Allocation across billing lines + scheduled workload costs.
// A workload's costScheduled is attributed to its team/project (and tags);
// billing lines and workloads with no team go to unallocated. byTeam /
// byProject / byTag keep the billed-vs-workload split visible so actuals
// are never silently mixed with scheduled estimates.
export function allocateCosts(lines, workloads) {
  const byTeam = {};
  const byProject = {};
  const byTag = {};
  const bump = (map, key, field, amount) => {
    if (!key) return;
    if (!map[key]) map[key] = { billedUsd: 0, workloadUsd: 0, totalUsd: 0 };
    map[key][field] = round2(map[key][field] + amount);
    map[key].totalUsd = round2(map[key].billedUsd + map[key].workloadUsd);
  };
  let billedUsd = 0;
  let workloadUsd = 0;
  let unallocatedBilled = 0;
  let unallocatedWorkload = 0;
  let lineCount = 0;
  let workloadCount = 0;

  for (const l of lines) {
    const cost = l.billedCost || 0;
    billedUsd = round2(billedUsd + cost);
    lineCount += 1;
    if (l.team) bump(byTeam, l.team, "billedUsd", cost);
    else unallocatedBilled = round2(unallocatedBilled + cost);
    if (l.project) bump(byProject, l.project, "billedUsd", cost);
    for (const t of l.tags || []) bump(byTag, t, "billedUsd", cost);
  }

  for (const w of workloads || []) {
    if (!["scheduled", "completed"].includes(w.status)) continue;
    if (w.costScheduled === null || w.costScheduled === undefined) continue;
    const cost = Number(w.costScheduled) || 0;
    workloadUsd = round2(workloadUsd + cost);
    workloadCount += 1;
    if (w.team) bump(byTeam, w.team, "workloadUsd", cost);
    else unallocatedWorkload = round2(unallocatedWorkload + cost);
    if (w.project) bump(byProject, w.project, "workloadUsd", cost);
    for (const t of w.tags || []) bump(byTag, t, "workloadUsd", cost);
  }

  const totalUsd = round2(billedUsd + workloadUsd);
  const unallocatedUsd = round2(unallocatedBilled + unallocatedWorkload);
  const allocatedUsd = round2(totalUsd - unallocatedUsd);
  // Arrays, not maps: the Allocation page renders these with .map() — an
  // object here used to throw "rows.map is not a function" there too.
  const sortDesc = (map) =>
    Object.entries(map)
      .sort((a, b) => b[1].totalUsd - a[1].totalUsd)
      .map(([name, v]) => ({
        name,
        cost: v.totalUsd,
        billedUsd: v.billedUsd,
        workloadUsd: v.workloadUsd,
        pct: totalUsd > 0 ? round2((v.totalUsd / totalUsd) * 100) : 0,
      }));
  return {
    byTeam: sortDesc(byTeam),
    byProject: sortDesc(byProject),
    byTag: sortDesc(byTag),
    unallocated: {
      billedUsd: unallocatedBilled,
      workloadUsd: unallocatedWorkload,
      totalUsd: unallocatedUsd,
      // `cost` is the alias the Allocation page reads.
      cost: unallocatedUsd,
      pct: totalUsd > 0 ? round2((unallocatedUsd / totalUsd) * 100) : 0,
    },
    totals: { billedUsd, workloadUsd, totalUsd, allocatedUsd },
    coveragePct: totalUsd > 0 ? round2((allocatedUsd / totalUsd) * 100) : 100,
    lineCount,
    workloadCount,
  };
}

// --- CSV export ---------------------------------------------------------------

const EXPORT_COLUMNS = [
  "date", "billingPeriod", "service", "serviceCategory", "region", "resourceId",
  "chargeCategory", "billedCost", "effectiveCost", "listCost", "currency",
  "team", "project", "tags",
];

function csvEscape(value) {
  if (value === null || value === undefined) return "";
  const s = String(value);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function billingLinesToCsv(lines) {
  const comment =
    `# CarbonShift billing export — methodology ${METHODOLOGY_VERSION} — ${FACTOR_NOTE}`;
  const header = EXPORT_COLUMNS.join(",");
  const rows = lines.map((l) =>
    EXPORT_COLUMNS.map((c) => {
      if (c === "tags") return csvEscape((l.tags || []).join(";"));
      return csvEscape(l[c]);
    }).join(","),
  );
  return [comment, header, ...rows].join("\n") + "\n";
}

// --- Workload allocation fields ----------------------------------------------
// Picks {team, project, tags} off a workload create/update body so the
// coordinator can store them on the workload. Trimmed strings; tags are
// "k=v" strings, deduped, capped at 20.

export function allocationFields(body = {}) {
  const team = typeof body.team === "string" ? body.team.trim() : "";
  const project = typeof body.project === "string" ? body.project.trim() : "";
  let tags = [];
  if (Array.isArray(body.tags)) {
    tags = body.tags.filter((t) => typeof t === "string").map((t) => t.trim());
  } else if (body.tags && typeof body.tags === "object") {
    tags = Object.entries(body.tags).map(([k, v]) => `${String(k).trim()}=${String(v).trim()}`);
  } else if (typeof body.tags === "string") {
    tags = body.tags.split(",").map((t) => t.trim());
  }
  tags = [...new Set(tags.filter(Boolean))].slice(0, 20);
  return { team: team || null, project: project || null, tags };
}

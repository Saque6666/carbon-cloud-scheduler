// Billing tests (M1, M4): CUR / FOCUS 1.2 parsing, reconciliation math,
// allocation coverage, upload validation, and the API handlers against an
// isolated temp data dir (CARBONSHIFT_DATA_DIR) — never real data.
// Fixture rows below are hand-written samples, not real billing data.

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "carbonshift-billing-test-"));
process.env.CARBONSHIFT_DATA_DIR = tmpDir;

const {
  parseBillingCsv,
  reconcile,
  summarizeLines,
  allocateCosts,
  allocationFields,
  billingLinesToCsv,
  billingLineId,
} = await import("../src/billing.mjs");
const {
  uploadBilling,
  billingSummary,
  billingLines,
  billingExportCsv,
  allocationSummary,
} = await import("../src/api-billing.mjs");
const { readCollection, writeCollection } = await import("../src/store.mjs");

// --- Hand-written fixtures (test data only) ---------------------------------

const FOCUS_CSV = [
  "BilledCost,EffectiveCost,ListCost,ChargeCategory,ServiceCategory,ServiceName,RegionId,ResourceId,BillingPeriodStart,ChargePeriodStart,BillingCurrency,Tags",
  '10.50,9.00,12.00,Usage,Compute,AmazonEC2,eu-west-2,i-123,2026-12-01T00:00:00Z,2026-12-05T00:00:00Z,USD,"{""team"": ""platform"", ""project"": ""carbonshift""}"',
  '5.25,5.25,5.25,Usage,Storage,AmazonS3,eu-west-3,bucket-1,2026-12-01T00:00:00Z,2026-12-06T00:00:00Z,USD,"{}"',
  "2.00,2.00,2.00,Tax,Tax,AmazonEC2,eu-west-2,,2026-12-01T00:00:00Z,2026-12-05T00:00:00Z,USD,",
  "bad-row-with-no-service,,,,,,,,,,,",
].join("\n");

const CUR_CSV = [
  "lineItem/UnblendedCost,lineItem/ProductCode,lineItem/LineItemType,product/regionCode,lineItem/ResourceId,lineItem/UsageStartDate,lineItem/CurrencyCode,resourceTags/user:team,resourceTags/user:project,pricing/publicOnDemandCost",
  "3.40,AmazonEC2,Usage,eu-west-2,i-999,2026-12-03T00:00:00Z,USD,platform,carbonshift,4.00",
  "1.10,AmazonS3,Usage,eu-west-3,bucket-9,2026-12-04T00:00:00Z,USD,,,1.10",
].join("\n");

// --- Parser -------------------------------------------------------------------

test("FOCUS 1.2: parses rows, maps team/project from Tags JSON", () => {
  const { format, lines, skipped } = parseBillingCsv(FOCUS_CSV);
  assert.equal(format, "focus");
  assert.equal(lines.length, 3);
  assert.equal(skipped, 1); // the bad row with no service/cost
  const ec2 = lines.find((l) => l.resourceId === "i-123");
  assert.equal(ec2.service, "AmazonEC2");
  assert.equal(ec2.serviceCategory, "Compute");
  assert.equal(ec2.region, "eu-west-2");
  assert.equal(ec2.billedCost, 10.5);
  assert.equal(ec2.effectiveCost, 9);
  assert.equal(ec2.listCost, 12);
  assert.equal(ec2.chargeCategory, "Usage");
  assert.equal(ec2.billingPeriod, "2026-12");
  assert.equal(ec2.date, "2026-12-05");
  assert.equal(ec2.currency, "USD");
  assert.equal(ec2.team, "platform");
  assert.equal(ec2.project, "carbonshift");
  assert.deepEqual(ec2.tags, ["team=platform", "project=carbonshift"]);
  const tax = lines.find((l) => l.chargeCategory === "Tax");
  assert.equal(tax.team, null);
  assert.equal(tax.resourceId, "");
});

test("FOCUS: line id is a stable hash of period+resource+service+category", () => {
  const a = parseBillingCsv(FOCUS_CSV).lines;
  const b = parseBillingCsv(FOCUS_CSV).lines;
  assert.deepEqual(a.map((l) => l.id), b.map((l) => l.id));
  assert.equal(
    a[0].id,
    billingLineId({ billingPeriod: "2026-12", resourceId: "i-123", service: "AmazonEC2", chargeCategory: "Usage" }),
  );
});

test("CUR: parses rows, maps user:team / user:project resource tags", () => {
  const { format, lines, skipped } = parseBillingCsv(CUR_CSV);
  assert.equal(format, "cur");
  assert.equal(lines.length, 2);
  assert.equal(skipped, 0);
  const ec2 = lines.find((l) => l.resourceId === "i-999");
  assert.equal(ec2.service, "AmazonEC2");
  assert.equal(ec2.region, "eu-west-2");
  assert.equal(ec2.billedCost, 3.4);
  assert.equal(ec2.effectiveCost, 3.4); // CUR has no amortised column
  assert.equal(ec2.listCost, 4); // from pricing/publicOnDemandCost
  assert.equal(ec2.team, "platform");
  assert.equal(ec2.project, "carbonshift");
  assert.deepEqual(ec2.tags, ["team=platform", "project=carbonshift"]);
  const s3 = lines.find((l) => l.resourceId === "bucket-9");
  assert.equal(s3.team, null);
  assert.deepEqual(s3.tags, []);
});

test("Parser: unrecognised headers are rejected with a clear error", () => {
  assert.throws(
    () => parseBillingCsv("Foo,Bar,Baz\n1,2,3\n"),
    /Unrecognised billing file: expected FOCUS 1\.2 columns.*or AWS CUR columns/,
  );
});

test("Parser: empty file is rejected", () => {
  assert.throws(() => parseBillingCsv(""), /empty/);
  assert.throws(() => parseBillingCsv("BilledCost,ServiceName\n"), /no data rows/);
});

test("Parser: quoted commas inside a field survive", () => {
  const csv = [
    "BilledCost,EffectiveCost,ListCost,ChargeCategory,ServiceCategory,ServiceName,RegionId,ResourceId,BillingPeriodStart,BillingCurrency,Tags",
    '1.00,1.00,1.00,Usage,Compute,"Amazon, EC2",eu-west-2,i-1,2026-12-01T00:00:00Z,USD,',
  ].join("\n");
  const { lines } = parseBillingCsv(csv);
  assert.equal(lines[0].service, "Amazon, EC2");
});

// --- Reconciliation + summary math --------------------------------------------

test("Reconciliation: diff = ingested − invoice total; 1-cent tolerance", () => {
  const lines = [{ billedCost: 10.5 }, { billedCost: 5.25 }, { billedCost: 2 }];
  const exact = reconcile(lines, 17.75);
  assert.equal(exact.ingestedUsd, 17.75);
  assert.equal(exact.diffUsd, 0);
  assert.equal(exact.reconciled, true);
  const penny = reconcile(lines, 17.76);
  assert.equal(penny.diffUsd, -0.01);
  assert.equal(penny.reconciled, true);
  const off = reconcile(lines, 18.0);
  assert.equal(off.diffUsd, -0.25);
  assert.equal(off.reconciled, false);
  const none = reconcile(lines, null);
  assert.equal(none.diffUsd, null);
  assert.equal(none.reconciled, false);
});

test("Summary: totals, byService/byRegion, unallocated and coverage", () => {
  const { lines } = parseBillingCsv(FOCUS_CSV);
  const s = summarizeLines(lines, {});
  assert.deepEqual(s.totals, { billed: 17.75, effective: 16.25, list: 19.25 });
  // Breakdowns are arrays ({name, cost, pct}) — the Explorer renders them
  // with .map(); an object here threw "rows.map is not a function".
  assert.deepEqual(s.byService, [
    { name: "AmazonEC2", cost: 12.5, pct: 70.42 },
    { name: "AmazonS3", cost: 5.25, pct: 29.58 },
  ]);
  assert.deepEqual(s.byRegion, [
    { name: "eu-west-2", cost: 12.5, pct: 70.42 },
    { name: "eu-west-3", cost: 5.25, pct: 29.58 },
  ]);
  assert.deepEqual(s.byTeam, [{ name: "platform", cost: 10.5, pct: 59.15 }]);
  assert.deepEqual(s.unallocated, { cost: 7.25, pct: 40.85 });
  assert.equal(s.coveragePct, 59.15);
  assert.equal(s.freshness.status, "never");
});

test("Allocation: lines + scheduled workload costs by team/project/tag", () => {
  const { lines } = parseBillingCsv(FOCUS_CSV);
  const workloads = [
    { status: "scheduled", costScheduled: 4, team: "platform", project: "carbonshift", tags: ["env=prod"] },
    { status: "completed", costScheduled: 6, team: null, project: null, tags: [] },
    { status: "queued", costScheduled: 99, team: "platform", project: null, tags: [] }, // not scheduled: ignored
  ];
  const a = allocateCosts(lines, workloads);
  assert.deepEqual(a.totals, { billedUsd: 17.75, workloadUsd: 10, totalUsd: 27.75, allocatedUsd: 14.5 });
  // Allocation groups are arrays ({name, cost, billedUsd, workloadUsd, pct}).
  const byName = (rows) => Object.fromEntries(rows.map((r) => [r.name, r]));
  assert.deepEqual(byName(a.byTeam).platform, { name: "platform", cost: 14.5, billedUsd: 10.5, workloadUsd: 4, pct: 52.25 });
  assert.deepEqual(byName(a.byProject).carbonshift, { name: "carbonshift", cost: 14.5, billedUsd: 10.5, workloadUsd: 4, pct: 52.25 });
  assert.deepEqual(byName(a.byTag)["env=prod"], { name: "env=prod", cost: 4, billedUsd: 0, workloadUsd: 4, pct: 14.41 });
  assert.deepEqual(a.unallocated, { billedUsd: 7.25, workloadUsd: 6, totalUsd: 13.25, cost: 13.25, pct: 47.75 });
  assert.equal(a.coveragePct, 52.25);
  assert.equal(a.lineCount, 3);
  assert.equal(a.workloadCount, 2);
});

test("allocationFields: trims, normalises tags, caps at 20", () => {
  assert.deepEqual(
    allocationFields({ team: "  platform ", project: " carbonshift ", tags: ["env=prod", " env=prod ", ""] }),
    { team: "platform", project: "carbonshift", tags: ["env=prod"] },
  );
  assert.deepEqual(
    allocationFields({ tags: { team: "platform", env: "prod" } }),
    { team: null, project: null, tags: ["team=platform", "env=prod"] },
  );
  assert.deepEqual(
    allocationFields({ tags: "a=1, b=2" }),
    { team: null, project: null, tags: ["a=1", "b=2"] },
  );
  const many = allocationFields({ tags: Array.from({ length: 25 }, (_, i) => `k${i}=v`) });
  assert.equal(many.tags.length, 20);
  assert.deepEqual(allocationFields({}), { team: null, project: null, tags: [] });
});

// --- Handlers (isolated store) -------------------------------------------------

test("uploadBilling: imports, dedupes on re-import, updates billingmeta", async () => {
  const userId = "u-upload-1";
  const first = await uploadBilling({ filename: "cur-dec.csv", csv: CUR_CSV }, userId);
  assert.equal(first.imported, 2);
  assert.equal(first.skipped, 0);
  assert.equal(first.linesCount, 2);
  assert.equal(first.invoiceMonth, "2026-12");
  assert.equal(first.totalUsd, 4.5);
  assert.equal(first.freshness.status, "fresh");
  const second = await uploadBilling({ filename: "cur-dec.csv", csv: CUR_CSV }, userId);
  assert.equal(second.imported, 0);
  assert.equal(second.skipped, 2);
  assert.equal(second.linesCount, 2);
  const meta = (await readCollection("billingmeta"))[userId];
  assert.equal(meta.linesCount, 2);
  assert.equal(meta.lastSource, "cur-dec.csv");
  assert.equal(meta.invoiceMonth, "2026-12");
});

test("uploadBilling: unrecognised headers rejected; empty file rejected", async () => {
  await assert.rejects(
    uploadBilling({ filename: "x.csv", csv: "Foo,Bar\n1,2\n" }, "u-upload-2"),
    /Unrecognised billing file/,
  );
  await assert.rejects(
    uploadBilling({ filename: "x.csv", csv: "" }, "u-upload-2"),
    /No billing file provided/,
  );
});

test("uploadBilling + billingSummary: invoice reconciliation flows through", async () => {
  const userId = "u-upload-3";
  await uploadBilling({ filename: "focus.csv", csv: FOCUS_CSV, invoiceTotalUsd: 17.75 }, userId);
  const s = await billingSummary(userId, "2026-12");
  assert.equal(s.period, "2026-12");
  assert.equal(s.totals.billed, 17.75);
  assert.deepEqual(s.invoice, { total: 17.75, diffUsd: 0, reconciled: true });
  assert.equal(s.coveragePct, 59.15);
  // A mismatching invoice total surfaces as an unreconciled diff.
  const userId2 = "u-upload-4";
  await uploadBilling({ filename: "focus.csv", csv: FOCUS_CSV, invoiceTotalUsd: 20 }, userId2);
  const s2 = await billingSummary(userId2, "2026-12");
  assert.deepEqual(s2.invoice, { total: 20, diffUsd: -2.25, reconciled: false });
});

test("billingSummary: period defaults to the imported month; empty user is zeroed", async () => {
  const s = await billingSummary("u-upload-1");
  assert.equal(s.period, "2026-12");
  assert.equal(s.totals.billed, 4.5);
  assert.equal(s.freshness.status, "fresh");
  const empty = await billingSummary("u-nobody");
  assert.equal(empty.period, null);
  assert.deepEqual(empty.totals, { billed: 0, effective: 0, list: 0 });
  assert.equal(empty.coveragePct, 100);
  assert.deepEqual(empty.invoice, { total: null, diffUsd: null, reconciled: false });
});

test("billingLines: filters + pagination", async () => {
  const userId = "u-upload-1"; // CUR fixture: 2 lines
  const all = await billingLines(userId, {});
  assert.equal(all.total, 2);
  assert.equal(all.lines.length, 2);
  const page = await billingLines(userId, { limit: 1, offset: 1 });
  assert.equal(page.lines.length, 1);
  assert.equal(page.total, 2);
  const byTeam = await billingLines(userId, { team: "platform" });
  assert.equal(byTeam.total, 1);
  assert.equal(byTeam.lines[0].resourceId, "i-999");
  const byService = await billingLines(userId, { service: "AmazonS3" });
  assert.equal(byService.total, 1);
  const none = await billingLines(userId, { period: "2026-11" });
  assert.equal(none.total, 0);
});

test("billingExportCsv: comment line with methodology + header + rows", async () => {
  const csv = await billingExportCsv("u-upload-1", {});
  const rows = csv.split("\n");
  assert.match(rows[0], /^# CarbonShift billing export — methodology carbonshift-billing\/1\.0/);
  assert.match(rows[0], /No prices, costs, or usage are estimated/);
  assert.equal(
    rows[1],
    "date,billingPeriod,service,serviceCategory,region,resourceId,chargeCategory,billedCost,effectiveCost,listCost,currency,team,project,tags",
  );
  assert.equal(rows.filter((r) => r.startsWith("2026-12")).length, 2);
});

test("billingLinesToCsv: commas and quotes in fields are escaped", () => {
  const csv = billingLinesToCsv([{
    date: "2026-12-05", billingPeriod: "2026-12", service: 'Amazon, "EC2"', serviceCategory: "",
    region: "eu-west-2", resourceId: "i-1", chargeCategory: "Usage",
    billedCost: 1, effectiveCost: 1, listCost: 1, currency: "USD",
    team: null, project: null, tags: ["a=b", "c=d"],
  }]);
  assert.match(csv, /"Amazon, ""EC2"""/);
  assert.match(csv, /a=b;c=d/);
});

test("allocationSummary: combines lines with the user's scheduled workloads", async () => {
  const userId = "u-alloc-1";
  await uploadBilling({ filename: "focus.csv", csv: FOCUS_CSV }, userId);
  const workloads = await readCollection("workloads");
  workloads["wl-1"] = { id: "wl-1", userId, status: "scheduled", costScheduled: 4, team: "platform", project: "carbonshift", tags: [] };
  workloads["wl-2"] = { id: "wl-2", userId, status: "completed", costScheduled: 6, team: null, project: null, tags: [] };
  workloads["wl-other"] = { id: "wl-other", userId: "someone-else", status: "scheduled", costScheduled: 100, team: "platform", project: null, tags: [] };
  await writeCollection("workloads", workloads);
  const a = await allocationSummary(userId);
  assert.equal(a.totals.totalUsd, 27.75); // 17.75 billed + 10 workload; other user's 100 excluded
  assert.ok(Array.isArray(a.byTeam), "byTeam must be an array for the Allocation page (.map)");
  assert.ok(Array.isArray(a.byProject), "byProject must be an array");
  assert.ok(Array.isArray(a.byTag), "byTag must be an array");
  const platform = a.byTeam.find((r) => r.name === "platform");
  assert.equal(platform.cost, 14.5);
  assert.equal(platform.billedUsd, 10.5);
  assert.equal(platform.workloadUsd, 4);
  assert.equal(a.unallocated.totalUsd, 13.25);
  assert.equal(a.unallocated.cost, 13.25); // cost alias the Allocation page reads
  assert.equal(a.coveragePct, 52.25);
});

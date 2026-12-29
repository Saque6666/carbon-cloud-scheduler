// CarbonShift browser-defect regressions (29 Dec evening real-browser check).
// One test per defect found on the rebuilt site, so a rebuild cannot silently
// reintroduce them. node:test + node:assert only; the HTTP tests spin up the
// real server on an ephemeral port with an isolated temp data dir, in
// fallback (local-file) mode — no Firebase, no network.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "carbonshift-browser-defects-"));
process.env.CARBONSHIFT_DATA_DIR = tmpDir;

import { setPriceTable, candidateWindows } from "../src/engine.mjs";
import { buildRecommendation } from "../src/recommendations.mjs";
import { pages, recommendationCard } from "../src/views.mjs";

const { createServer } = await import("../src/server.mjs");

const appJs = fs.readFileSync(path.join(ROOT, "public/app.js"), "utf8");
const css = fs.readFileSync(path.join(ROOT, "public/style.css"), "utf8");

let server;
let base;
let counter = 0;
const uniq = () => `${Date.now()}-${++counter}`;
const PASSWORD = "Str0ngPassw0rd!";

before(async () => {
  server = createServer();
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  await new Promise((resolve) => server.close(resolve));
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

async function req(p, { method = "GET", body, cookie } = {}) {
  const headers = { "Content-Type": "application/json" };
  if (cookie) headers.Cookie = cookie;
  const r = await fetch(base + p, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await r.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* non-JSON body */ }
  const setCookie = r.headers.get("set-cookie");
  return { status: r.status, json, text, cookie: setCookie ? setCookie.split(";")[0] : null };
}

async function signupUser({ name = "Defect Probe", timezone = "Asia/Kolkata" } = {}) {
  const email = `defect-${uniq()}@example.com`;
  const r = await req("/api/auth/signup", {
    method: "POST",
    body: { name, email, password: PASSWORD, defaultRegion: "eu-west-3", timezone },
  });
  assert.equal(r.status, 201, `signup must succeed: ${r.text}`);
  return { email, cookie: r.cookie };
}

// --- Defect 1: Allocation page never loads ---------------------------------

test("Defect 1: the Allocation page is wired to load on navigation", () => {
  assert.ok(appJs.includes('if (page === "allocation") initAllocation();'),
    "DOMContentLoaded must call initAllocation() for the allocation page — it was defined but never called");
});

test("Defect 1+3: billing summary and allocation APIs return arrays the UI can .map()", async () => {
  const { cookie } = await signupUser();
  const s = await req("/api/billing/summary", { cookie });
  assert.equal(s.status, 200);
  for (const key of ["byService", "byRegion", "byTeam", "byProject"]) {
    assert.ok(Array.isArray(s.json[key]), `${key} must be an array, not an object map (Explorer calls rows.map)`);
  }
  const a = await req("/api/allocation", { cookie });
  assert.equal(a.status, 200);
  for (const key of ["byTeam", "byProject", "byTag"]) {
    assert.ok(Array.isArray(a.json[key]), `${key} must be an array, not an object map (Allocation calls rows.map)`);
  }
  assert.equal(typeof a.json.unallocated.cost, "number", "unallocated must carry the cost alias the Allocation page reads");
});

// --- Defect 2: install banner "Not now" does not dismiss --------------------

test("Defect 2: the install banner's [hidden] attribute actually hides it, and it never overlaps content", () => {
  assert.ok(/\.install-banner\[hidden\]\s*\{\s*display:\s*none/.test(css),
    "style.css must override display:flex for .install-banner[hidden] — without it the banner can never be hidden");
  assert.ok(css.includes("body.has-install-banner"),
    "style.css must reserve bottom padding while the banner is visible so it never overlaps hero/footer content");
  assert.ok(appJs.includes('document.body.classList.add("has-install-banner")'),
    "showing the banner must add the body padding class");
  assert.ok(appJs.includes('document.body.classList.remove("has-install-banner")'),
    "dismissing the banner must remove the body padding class");
});

// --- Defect 3: Explorer shows a raw error -----------------------------------

test("Defect 3: the Explorer never renders a raw JS error as the empty state", () => {
  assert.ok(!appJs.includes("esc(e.message)") || appJs.includes("Billing could not be loaded"),
    "the billing summary catch must show a friendly message, not the raw error text");
  assert.ok(appJs.includes("Billing could not be loaded."),
    "the billing summary failure state must explain what happened and what to do next");
  assert.ok(appJs.includes("function toRows"),
    "breakdown rendering must normalise object maps to arrays instead of calling .map on an object");
});

// --- Defect 4: signup name/timezone not persisted ---------------------------

test("Defect 4: signup name/timezone persist, and Settings can change the timezone", async () => {
  const { cookie } = await signupUser({ name: "Defect Four", timezone: "Asia/Kolkata" });
  const me1 = await req("/api/auth/me", { cookie });
  assert.equal(me1.status, 200);
  assert.equal(me1.json.user.name, "Defect Four", "signup name must come back from /api/auth/me");
  assert.equal(me1.json.user.timezone, "Asia/Kolkata", "signup timezone must come back from /api/auth/me");
  // The Settings save must send the timezone — the old PUT only sent
  // name/defaultRegion, so a timezone change from Settings could never save.
  assert.ok(appJs.includes('timezone: fd.get("timezone")'),
    "the profile save must include the timezone field");
  const put = await req("/api/auth/me", {
    method: "PUT", cookie,
    body: { name: "Defect Four", defaultRegion: "eu-west-3", timezone: "Europe/London" },
  });
  assert.equal(put.status, 200);
  const me2 = await req("/api/auth/me", { cookie });
  assert.equal(me2.json.user.timezone, "Europe/London", "a timezone saved from Settings must persist");
});

// --- Defect 5: recommendations look broken ----------------------------------

const FLAT_PRICES = {
  source: "test-fixture",
  fetchedAt: "2027-01-01T00:00:00.000Z",
  instanceTypes: { "t3.medium": { vcpus: 2, memoryGiB: 4 } },
  prices: {
    "t3.medium": {
      "eu-west-3": 0.10, "eu-west-2": 0.10, "us-east-1": 0.10,
      "ap-southeast-1": 0.10, "eu-west-1": 0.10, "ap-south-1": 0.10,
    },
  },
};

test("Defect 5: a flat live rate yields a flat curve with an explanation, and zero savings say why", () => {
  setPriceTable(FLAT_PRICES);
  const NOW = new Date("2027-01-05T19:00:00Z");
  // Every region publishes the same flat live rate with no forecast, and
  // every region costs the same — so the best window is right now and the
  // saving is genuinely zero.
  const flat = (source) => ({ source, fetchedAt: "2027-01-05T19:00:00Z", current: 15 });
  const overrides = {
    "eu-west-3": flat("live-fr"), "eu-west-2": flat("live-uk"),
    "us-east-1": flat("live-electricitymaps"), "ap-southeast-1": flat("live-electricitymaps"),
    "eu-west-1": flat("live-electricitymaps"), "ap-south-1": flat("live-electricitymaps"),
  };
  const workload = {
    id: "wl-flat", name: "Nightly database backup", type: "backup", class: "deferrable",
    durationHours: 3, deadline: new Date("2027-01-06T19:00:00Z").toISOString(),
    computeUnits: 1, instanceType: "t3.medium", regionPreference: "any", team: "Platform",
  };
  const wins = candidateWindows(workload, { now: NOW, overrides, defaultRegion: "eu-west-3" });
  assert.ok(wins.length > 0, "fixture must yield windows");
  const rec = buildRecommendation(workload, wins, wins.baseline, { now: NOW });
  assert.equal(rec.moneySaved, 0, "flat prices mean no money saving");
  assert.equal(rec.co2AvoidedG, 0, "a flat live rate means no carbon saving");
  assert.match(rec.zeroSavingReason || "", /right now/i,
    "a zero saving must explain that the best window is right now");
  assert.equal(rec.curveFlat, true, "the curve must be flagged flat when every hour scores the same");
  assert.equal(rec.flatIntensity, 15);
  assert.match(rec.curveBasis || "", /Flat at 15 gCO₂\/kWh/,
    "the flat curve must be explained on the card, not rendered as a meaningless row of dots");
  assert.ok(!/\d{4}-\d{2}-\d{2}T\d{2}:/.test(rec.statusHistory[0].note),
    "the status-history note must not contain a raw ISO timestamp");
});

test("Defect 5: the recommendation card formats every timestamp and shows the zero-saving reason", () => {
  const rec = {
    workloadId: "wl-1", workloadName: "Nightly database backup",
    window: { region: "eu-west-3", startISO: "2026-12-30T09:00:00.000Z", endISO: "2026-12-30T12:00:00.000Z" },
    chosenStart: "2026-12-30T09:00:00.000Z",
    curve: [
      { hourISO: "2026-12-30T09:00:00.000Z", intensity: 15, pricePerHour: 0.1, cost: 0.3, co2G: 18, chosen: true },
      { hourISO: "2026-12-30T10:00:00.000Z", intensity: 15, pricePerHour: 0.1, cost: 0.3, co2G: 18, chosen: false },
    ],
    curveFlat: true, flatIntensity: 15,
    curveBasis: "Flat at 15 gCO₂/kWh — the live grid rate for eu-west-3 does not vary over this window, so every hour scores the same.",
    zeroSavingReason: "The best window is right now — the cheapest, lowest-carbon slot starts now, so waiting would not save money or carbon.",
    moneySaved: 0, co2AvoidedG: 0,
    savingsBasis: "Savings vs running now in eu-west-3.",
    deadline: "2027-01-01T09:44:34.147Z",
    fallback: "Run now if the forecast fails.",
    confidence: "medium", owner: "platform-team", status: "pending",
    statusHistory: [{ at: "2026-12-29T10:00:00.000Z", status: "created", note: "Recommendation generated" }],
  };
  const html = recommendationCard(rec);
  assert.ok(!html.includes("2027-01-01T09:44:34.147Z"), "the deadline must not be a raw ISO timestamp");
  assert.ok(!html.includes("2026-12-30T09:00:00.000Z"), "the window start must not be a raw ISO timestamp");
  assert.ok(!html.includes("2026-12-29T10:00:00.000Z"), "the status-history time must not be a raw ISO timestamp");
  assert.ok(html.includes("Jan 2027"), "timestamps must be human-readable");
  assert.ok(html.includes("The best window is right now"), "the card must explain a zero saving");
  assert.ok(html.includes("Flat at 15 gCO₂/kWh"), "the card must explain a flat curve");
});

// --- Defect 6: account deletion blocked by a native prompt -------------------

test("Defect 5: server-generated history/audit text formats timestamps, never raw ISO", () => {
  const serverJs = fs.readFileSync(path.join(ROOT, "src/server.mjs"), "utf8");
  assert.ok(serverJs.includes("from ${fmtUTC(result.startISO)} to ${fmtUTC(result.endISO)}"),
    "the scheduled history/audit detail must format the window as human-readable UTC");
  assert.ok(!serverJs.includes("from ${result.startISO} to ${result.endISO}"),
    "no history/audit detail may embed a raw ISO timestamp");
  assert.ok(!serverJs.includes("new Date(result.startISO).toLocaleString()"),
    "the reschedule alert must use the labelled UTC format, not the server's locale string");
});

test("Defect 6: account deletion uses an in-page dialog — no native prompt() anywhere", () => {
  const settings = pages.settings();
  assert.ok(settings.includes('id="delete-account-modal"'), "Settings needs the in-page delete-account dialog");
  assert.ok(settings.includes('id="delete-account-form"'), "the dialog needs its own form");
  assert.ok(settings.includes('id="delete-account-password"'), "the dialog needs a password field");
  // A real native prompt() call always passes a message string; comments
  // mentioning prompt() and deferred.prompt() (PWA install) do not count.
  assert.ok(!/(^|[^\w.])prompt\s*\(\s*["'`]/.test(appJs),
    "app.js must not call the native prompt() — browsers used for testing cannot type into it (deferred.prompt() for PWA install is fine)");
  const recs = pages.recommendations();
  assert.ok(recs.includes('id="snooze-modal"'), "the recommendations page needs the in-page snooze dialog too");
  assert.ok(appJs.includes('id="snooze-modal"') || appJs.includes('getElementById("snooze-modal")'),
    "app.js must wire the snooze dialog");
});

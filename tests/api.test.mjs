// CarbonShift API tests — node:test + node:assert only.
// Spins up the real server on an ephemeral port with an isolated temp data
// dir (CARBONSHIFT_DATA_DIR) so tests never touch real local data.
//
// Live carbon data is stubbed at the fetch layer with a canned UK Carbon
// Intensity API response (current reading 200 + a 48h forecast curve with a
// midday dip), so tests are deterministic and offline-safe. The stub stands
// in for the real API; the production code path is identical. The France
// (RTE eCO2mix) feed is stubbed as DOWN, so only London is live in these
// tests — otherwise the stub would hit the real network and Paris (16 g)
// would change every expectation below.

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "carbonshift-test-"));
process.env.CARBONSHIFT_DATA_DIR = tmpDir;

// --- Stub the UK Carbon Intensity API before the server module loads. ------
const realFetch = globalThis.fetch;
function ukSlots(fromISO) {
  const base = new Date(fromISO);
  const slots = [];
  for (let i = 0; i < 96; i++) {
    const from = new Date(base.getTime() + i * 30 * 60_000);
    const to = new Date(from.getTime() + 30 * 60_000);
    const hh = from.getUTCHours();
    const forecast = hh >= 12 && hh <= 15 ? 100 : hh >= 19 && hh <= 21 ? 400 : hh >= 6 && hh <= 8 ? 300 : 250;
    slots.push({ from: from.toISOString(), to: to.toISOString(), intensity: { forecast, actual: null, index: "low" } });
  }
  return slots;
}
function stubResponse(json) {
  return { ok: true, status: 200, json: async () => json };
}
globalThis.fetch = async (url, opts) => {
  const u = String(url);
  if (u.includes("api.carbonintensity.org.uk")) {
    if (u.includes("/regional/england")) {
      return stubResponse({ data: [{ data: [{ from: new Date().toISOString(), intensity: { forecast: 200, actual: 200, index: "low" } }] }] });
    }
    const m = u.match(/\/intensity\/([^/]+)\/fw48h/);
    if (m) return stubResponse({ data: ukSlots(decodeURIComponent(m[1])) });
    return stubResponse({ data: [] });
  }
  // France feed stubbed as down: only London is live in these tests.
  if (u.includes("opendata.reseaux-energies.fr")) {
    return { ok: false, status: 503, json: async () => ({}) };
  }
  return realFetch(url, opts);
};

const { createServer } = await import("../src/server.mjs");

let server;
let base;

before(async () => {
  server = createServer();
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  await new Promise((resolve) => server.close(resolve));
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

async function req(pathname, { method = "GET", body, cookie } = {}) {
  const headers = { "Content-Type": "application/json" };
  if (cookie) headers.Cookie = cookie;
  const res = await fetch(`${base}${pathname}`, {
    method,
    headers,
    redirect: "manual",
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* plain text */ }
  const setCookie = res.headers.get("set-cookie");
  return { status: res.status, json, text, cookie: setCookie ? setCookie.split(";")[0] : null, headers: res.headers };
}

const uniq = () => `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
const PASSWORD = "TestPass123!"; // meets the password policy (12+ chars, upper, lower, digit)

async function signupUser(defaultRegion = "ap-southeast-1") {
  const email = `user-${uniq()}@example.com`;
  const r = await req("/api/auth/signup", {
    method: "POST",
    body: { name: "Test User", email, password: PASSWORD, defaultRegion },
  });
  assert.equal(r.status, 201, JSON.stringify(r.json));
  assert.equal(r.json.user.email, email);
  assert.equal(r.json.user.defaultRegion, defaultRegion);
  return { email, cookie: r.cookie };
}

test("health reports version, storage kind and London carbon source", async () => {
  const r = await req("/api/health");
  assert.equal(r.status, 200);
  assert.equal(r.json.ok, true);
  assert.equal(r.json.version, "1.0.0");
  assert.equal(r.json.storage, "local");
  assert.ok(["live-uk", "live-electricitymaps", "unavailable"].includes(r.json.carbon.london));
});

test("security headers are present on pages and APIs", async () => {
  const home = await req("/");
  assert.equal(home.status, 200);
  assert.equal(home.headers.get("x-content-type-options"), "nosniff");
  assert.equal(home.headers.get("x-frame-options"), "DENY");
  assert.ok((home.headers.get("content-security-policy") || "").includes("default-src 'self'"));
  assert.ok(home.headers.get("referrer-policy"));
  const api = await req("/api/health");
  assert.equal(api.headers.get("x-content-type-options"), "nosniff");
});

test("auth is rejected without a session", async () => {
  for (const p of ["/api/workloads", "/api/budgets", "/api/alerts", "/api/dashboard", "/api/auth/me", "/api/audit", "/api/org"]) {
    const r = await req(p);
    assert.equal(r.status, 401, p);
    assert.ok(r.json.error);
  }
});

test("signup validation errors are returned as JSON", async () => {
  const badEmail = await req("/api/auth/signup", { method: "POST", body: { name: "X", email: "not-an-email", password: PASSWORD } });
  assert.equal(badEmail.status, 400);
  assert.match(badEmail.json.error, /valid email/);
  const shortPw = await req("/api/auth/signup", { method: "POST", body: { name: "X", email: `x-${uniq()}@example.com`, password: "short" } });
  assert.equal(shortPw.status, 400);
  assert.match(shortPw.json.error, /at least 12/);
  const weakPw = await req("/api/auth/signup", { method: "POST", body: { name: "X", email: `x-${uniq()}@example.com`, password: "alllowercase123" } });
  assert.equal(weakPw.status, 400);
  assert.match(weakPw.json.error, /uppercase/);
});

test("auth rate limiting blocks repeated failed logins", async () => {
  const email = `rl-${uniq()}@example.com`;
  const ok = await req("/api/auth/signup", { method: "POST", body: { name: "RL", email, password: PASSWORD } });
  assert.equal(ok.status, 201);
  // 12 failed logins in a row from the same client must trip the limiter.
  let limited = false;
  for (let i = 0; i < 12; i++) {
    const r = await req("/api/auth/login", { method: "POST", body: { email, password: "WrongPass123!" } });
    if (r.status === 429) { limited = true; break; }
    assert.equal(r.status, 401, `attempt ${i}: ${r.status}`);
  }
  assert.ok(limited, "expected a 429 after repeated failed logins");
});

test("full flow: signup -> example workflows -> login -> create -> schedule -> budgets -> alerts -> audit -> CSV", async () => {
  const { email, cookie } = await signupUser();

  // First sign-in seeds the 6 real-world example workflows.
  const list1 = await req("/api/workloads", { cookie });
  assert.equal(list1.status, 200);
  assert.equal(list1.json.workloads.length, 6);
  assert.ok(list1.json.workloads.every((w) => w.example === true));
  assert.ok(list1.json.workloads.every((w) => w.instanceType && w.notes));

  // Login works with the same credentials and yields a session.
  const login = await req("/api/auth/login", { method: "POST", body: { email, password: PASSWORD } });
  assert.equal(login.status, 200);
  assert.ok(login.cookie);
  const me = await req("/api/auth/me", { cookie: login.cookie });
  assert.equal(me.json.user.email, email);

  // Create a real deferrable workload.
  const deadline = new Date(Date.now() + 48 * 3600_000).toISOString();
  const created = await req("/api/workloads", {
    method: "POST", cookie: login.cookie,
    body: { name: "Nightly backup", type: "backup", class: "deferrable", durationHours: 3, deadline, computeUnits: 1, instanceType: "t3.medium", regionPreference: "any" },
  });
  assert.equal(created.status, 201, JSON.stringify(created.json));
  const wl = created.json.workload;
  assert.equal(wl.status, "queued");
  assert.equal(wl.instanceType, "t3.medium");

  // Candidate windows carry Green Scores with separate cost/carbon components,
  // and only cover the region with live data (London in the stub).
  const windows = await req(`/api/windows?workloadId=${wl.id}`, { cookie: login.cookie });
  assert.equal(windows.status, 200);
  assert.ok(windows.json.windows.length > 0);
  assert.ok(windows.json.windows.every((w) => w.region === "eu-west-2"));
  assert.ok(windows.json.windows.every((w) => Number.isInteger(w.costScore) && Number.isInteger(w.carbonScore)));

  // Schedule it: with the stubbed UK forecast the best window is a midday
  // low-carbon hour, so CO2 avoided is positive and the numbers trace to
  // the live stub data. Money saved is 0 here by construction: with only
  // London live, the before/after baseline is the same region and the real
  // AWS price does not vary by hour.
  const sched = await req(`/api/workloads/${wl.id}/schedule`, { method: "POST", cookie: login.cookie });
  assert.equal(sched.status, 200, JSON.stringify(sched.json));
  assert.equal(sched.json.workload.status, "scheduled");
  assert.equal(sched.json.workload.baselineRegion, "eu-west-2");
  assert.ok(sched.json.result.co2AvoidedG > 0, `co2AvoidedG=${sched.json.result.co2AvoidedG}`);
  assert.equal(sched.json.result.moneySaved, 0);
  assert.ok(Number.isInteger(sched.json.result.costScore));
  assert.ok(Number.isInteger(sched.json.result.carbonScore));

  // The five any-region examples schedule too; the Ireland-pinned one cannot
  // — there is no live carbon feed for eu-west-1 in the stub — and the API
  // says so plainly instead of scheduling on invented numbers.
  const examples = list1.json.workloads;
  let scheduledExamples = 0;
  for (const s of examples) {
    const r = await req(`/api/workloads/${s.id}/schedule`, { method: "POST", cookie: login.cookie });
    if (s.regionPreference === "eu-west-1") {
      assert.equal(r.status, 400, `${s.name}: ${JSON.stringify(r.json)}`);
      assert.match(r.json.error, /live carbon data/i);
    } else {
      assert.equal(r.status, 200, `${s.name}: ${JSON.stringify(r.json)}`);
      assert.ok(r.json.result.co2AvoidedG > 0, `${s.name}: co2AvoidedG=${r.json.result.co2AvoidedG}`);
      scheduledExamples++;
    }
  }
  assert.equal(scheduledExamples, 5);

  // Audit log records every scheduling decision with who/what/when.
  const audit = await req("/api/audit", { cookie: login.cookie });
  assert.equal(audit.status, 200);
  assert.ok(audit.json.audit.length >= 6, `audit entries: ${audit.json.audit.length}`);
  assert.ok(audit.json.audit.some((a) => a.action === "scheduled" && a.workloadName === "Nightly backup"));
  assert.ok(audit.json.audit.every((a) => a.userEmail === email && a.at));

  // CSV export: workload history and savings, downloadable as a file.
  const csv = await req("/api/export.csv", { cookie: login.cookie });
  assert.equal(csv.status, 200);
  assert.match(csv.headers.get("content-type"), /text\/csv/);
  assert.match(csv.headers.get("content-disposition"), /attachment/);
  assert.match(csv.text, /workload,.*money_saved_usd,.*co2_avoided_g/);
  assert.match(csv.text, /Nightly backup/);

  // Organisation settings: company name is stored and returned.
  const org = await req("/api/org", { method: "PUT", cookie: login.cookie, body: { companyName: "Acme Corp", department: "Platform Engineering" } });
  assert.equal(org.status, 200);
  assert.equal(org.json.org.companyName, "Acme Corp");
  const orgGet = await req("/api/org", { cookie: login.cookie });
  assert.equal(orgGet.json.org.companyName, "Acme Corp");

  // Budgets: default budgets exist, can be updated, usage is computed.
  const budgets = await req("/api/budgets", { cookie: login.cookie });
  assert.equal(budgets.status, 200);
  assert.equal(budgets.json.budgets.moneyBudgetUsd, 50);
  const updated = await req("/api/budgets", {
    method: "PUT", cookie: login.cookie, body: { moneyBudgetUsd: 0.05, carbonBudgetKg: 0.05 },
  });
  assert.equal(updated.status, 200);
  assert.equal(updated.json.budgets.moneyBudgetUsd, 0.05);

  // Tiny budgets + scheduled workloads => budget alerts were generated.
  const alerts = await req("/api/alerts", { cookie: login.cookie });
  assert.equal(alerts.status, 200);
  assert.ok(alerts.json.alerts.length > 0, "expected budget alerts");
  assert.ok(alerts.json.alerts.some((a) => a.type === "budget-exceeded" || a.type === "budget-warning"));
  const first = alerts.json.alerts[0];
  const read = await req(`/api/alerts/${first.id}/read`, { method: "POST", cookie: login.cookie });
  assert.equal(read.status, 200);
  assert.equal(read.json.alert.read, true);

  // Re-scheduling creates a rescheduled alert and an audit entry.
  const resched = await req(`/api/workloads/${wl.id}/schedule`, { method: "POST", cookie: login.cookie });
  assert.equal(resched.status, 200);
  const alerts2 = await req("/api/alerts", { cookie: login.cookie });
  assert.ok(alerts2.json.alerts.some((a) => a.type === "rescheduled"));
  const audit2 = await req("/api/audit", { cookie: login.cookie });
  assert.ok(audit2.json.audit.some((a) => a.action === "rescheduled"));

  // Dashboard totals reflect the scheduled work.
  const dash = await req("/api/dashboard", { cookie: login.cookie });
  assert.equal(dash.status, 200);
  assert.ok(dash.json.totals.co2AvoidedG > 0);
  assert.equal(dash.json.totals.scheduledCount, 6); // 5 examples + 1 created

  // Deadline enforcement via the API.
  const tooSoon = await req("/api/workloads", {
    method: "POST", cookie: login.cookie,
    body: { name: "Too soon", type: "batch", class: "deferrable", durationHours: 5, deadline: new Date(Date.now() + 2 * 3600_000).toISOString(), computeUnits: 1, instanceType: "t3.medium", regionPreference: "any" },
  });
  assert.equal(tooSoon.status, 400);
  assert.match(tooSoon.json.error, /Deadline is too soon/);

  // Change password, then log in with the new one.
  const cp = await req("/api/auth/change-password", {
    method: "POST", cookie: login.cookie, body: { currentPassword: PASSWORD, newPassword: "NewPass456!!" },
  });
  assert.equal(cp.status, 200);
  const login2 = await req("/api/auth/login", { method: "POST", body: { email, password: "NewPass456!!" } });
  assert.equal(login2.status, 200);
});

test("per-user isolation: one user cannot see or touch another user's workloads", async () => {
  const a = await signupUser();
  const b = await signupUser();
  const created = await req("/api/workloads", {
    method: "POST", cookie: a.cookie,
    body: { name: "Private job", type: "batch", class: "deferrable", durationHours: 2, deadline: new Date(Date.now() + 48 * 3600_000).toISOString(), computeUnits: 1, instanceType: "t3.medium", regionPreference: "any" },
  });
  assert.equal(created.status, 201);
  const id = created.json.workload.id;

  const bList = await req("/api/workloads", { cookie: b.cookie });
  assert.ok(!bList.json.workloads.some((w) => w.id === id));
  const bGet = await req(`/api/workloads/${id}`, { cookie: b.cookie });
  assert.equal(bGet.status, 404);
  const bDel = await req(`/api/workloads/${id}`, { method: "DELETE", cookie: b.cookie });
  assert.equal(bDel.status, 404);
  const bSched = await req(`/api/workloads/${id}/schedule`, { method: "POST", cookie: b.cookie });
  assert.equal(bSched.status, 404);

  // Logout invalidates the session.
  const out = await req("/api/auth/logout", { method: "POST", cookie: a.cookie });
  assert.equal(out.status, 200);
  const after = await req("/api/workloads", { cookie: a.cookie });
  assert.equal(after.status, 401);
});

test("contact form works without signing in and stores the message", async () => {
  const r = await req("/api/contact", { method: "POST", body: { name: "CTO", email: "cto@example.com", message: "Hello" } });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.equal(r.json.ok, true);
  const bad = await req("/api/contact", { method: "POST", body: { name: "", email: "nope", message: "" } });
  assert.equal(bad.status, 400);
});

test("forgot-password page renders and the login page links to it", async () => {
  const page = await req("/forgot-password");
  assert.equal(page.status, 200);
  assert.match(page.text, /Reset your password/);
  assert.match(page.text, /forgot-form/);
  assert.match(page.text, /Send reset link/);
  const login = await req("/login");
  assert.equal(login.status, 200);
  assert.match(login.text, /href="\/forgot-password"/);
  assert.match(login.text, /Forgot your password/);
});

test("forgot-password API validates the email and is truthful without Firebase", async () => {
  const bad = await req("/api/auth/forgot-password", { method: "POST", body: { email: "not-an-email" } });
  assert.equal(bad.status, 400);
  assert.match(bad.json.error, /valid email/);
  // This deployment has no Firebase config, so there is no email sender:
  // the API says so plainly instead of pretending an email was sent.
  const ok = await req("/api/auth/forgot-password", { method: "POST", body: { email: `reset-${uniq()}@example.com` } });
  assert.equal(ok.status, 400);
  assert.match(ok.json.error, /not available in this deployment/);
});

test("pages render: home, login, dashboard redirects when signed out", async () => {
  const home = await req("/");
  assert.equal(home.status, 200);
  assert.match(home.text, /CarbonShift/);
  assert.match(home.text, /compared with running now in your default region/);
  assert.doesNotMatch(home.text, /mini project|student project|prototype/i);
  // Strata logo lockup + Green Score explainer + tour are on the home page
  // (the 3D logo canvas was retired in the enterprise rebuild).
  assert.match(home.text, /logo-brand-strata-lockup-dark\.svg/);
  assert.doesNotMatch(home.text, /data-logo3d/);
  assert.match(home.text, /How the Green Score works/);
  assert.match(home.text, /two-minute tour/i);
  const dash = await req("/dashboard");
  assert.equal(dash.status, 302); // redirect to /login
});

test("static assets serve: 3D logo script, PWA icons, manifest, service worker", async () => {
  for (const p of ["/logo3d.js", "/manifest.json", "/sw.js", "/favicon.svg", "/icons/icon-180.png", "/icons/icon-192.png", "/icons/icon-512.png"]) {
    const r = await req(p);
    assert.equal(r.status, 200, p);
  }
  const manifest = await req("/manifest.json");
  assert.match(manifest.text, /"display":\s*"standalone"/);
  const logo = await req("/logo3d.js");
  assert.match(logo.text, /WebGL/);
});

test("RBAC regression: inviting a member must not lock the owner out of reports/exports", async () => {
  // Regression: roleOf returned null for the account owner once the members
  // list was non-empty (the owner is not in the list), so POST /api/reports
  // and the audit/billing CSV exports 403'd for the owner. The signed-in
  // user owns the account, so they keep owner access.
  const { cookie } = await signupUser();
  const invite = await req("/api/members/invite", {
    method: "POST", cookie, body: { email: `teammate-${uniq()}@example.com`, role: "editor" },
  });
  assert.equal(invite.status, 201);
  const report = await req("/api/reports", { method: "POST", cookie, body: { period: "2026-12" } });
  assert.equal(report.status, 201, JSON.stringify(report.json));
  const auditCsv = await req("/api/audit/export.csv", { cookie });
  assert.equal(auditCsv.status, 200, auditCsv.text.slice(0, 200));
  assert.match(auditCsv.text, /methodology version 2\.0\.0/);
  const billingCsv = await req("/api/billing/export?period=2026-12", { cookie });
  assert.equal(billingCsv.status, 200, billingCsv.text.slice(0, 200));
  const selfInvite = await req("/api/members/invite", {
    method: "POST", cookie, body: { email: (await req("/api/auth/me", { cookie })).json.user.email, role: "viewer" },
  });
  assert.equal(selfInvite.status, 400);
});

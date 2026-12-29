// CarbonShift API tests — node:test + node:assert only.
// Spins up the real server on an ephemeral port with an isolated temp data
// dir (CARBONSHIFT_DATA_DIR) so tests never touch real local data.

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "carbonshift-test-"));
process.env.CARBONSHIFT_DATA_DIR = tmpDir;

const { createServer } = await import("../server.mjs");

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
  return { status: res.status, json, text, cookie: setCookie ? setCookie.split(";")[0] : null };
}

const uniq = () => `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

async function signupUser() {
  const email = `user-${uniq()}@example.com`;
  const r = await req("/api/auth/signup", {
    method: "POST",
    body: { name: "Test User", email, password: "password123", defaultRegion: "ap-southeast-1" },
  });
  assert.equal(r.status, 201, JSON.stringify(r.json));
  assert.equal(r.json.user.email, email);
  assert.equal(r.json.user.defaultRegion, "ap-southeast-1");
  return { email, cookie: r.cookie };
}

test("health reports version, storage kind and London carbon source", async () => {
  const r = await req("/api/health");
  assert.equal(r.status, 200);
  assert.equal(r.json.ok, true);
  assert.equal(r.json.version, "1.0.0");
  assert.equal(r.json.storage, "local");
  assert.ok(["reference", "live-uk", "live-electricitymaps"].includes(r.json.carbon.london));
});

test("auth is rejected without a session", async () => {
  for (const p of ["/api/workloads", "/api/budgets", "/api/alerts", "/api/dashboard", "/api/auth/me"]) {
    const r = await req(p);
    assert.equal(r.status, 401, p);
    assert.ok(r.json.error);
  }
});

test("signup validation errors are returned as JSON", async () => {
  const badEmail = await req("/api/auth/signup", { method: "POST", body: { name: "X", email: "not-an-email", password: "password123" } });
  assert.equal(badEmail.status, 400);
  assert.match(badEmail.json.error, /valid email/);
  const shortPw = await req("/api/auth/signup", { method: "POST", body: { name: "X", email: `x-${uniq()}@example.com`, password: "short" } });
  assert.equal(shortPw.status, 400);
  assert.match(shortPw.json.error, /at least 8/);
});

test("full flow: signup -> seeded samples -> login -> create -> schedule -> budgets -> alerts", async () => {
  const { email, cookie } = await signupUser();

  // First sign-in seeds 5 sample workloads.
  const list1 = await req("/api/workloads", { cookie });
  assert.equal(list1.status, 200);
  assert.equal(list1.json.workloads.length, 5);
  assert.ok(list1.json.workloads.every((w) => w.sample === true));

  // Login works with the same credentials and yields a session.
  const login = await req("/api/auth/login", { method: "POST", body: { email, password: "password123" } });
  assert.equal(login.status, 200);
  assert.ok(login.cookie);
  const me = await req("/api/auth/me", { cookie: login.cookie });
  assert.equal(me.json.user.email, email);

  // Create a real deferrable workload.
  const deadline = new Date(Date.now() + 48 * 3600_000).toISOString();
  const created = await req("/api/workloads", {
    method: "POST", cookie: login.cookie,
    body: { name: "Nightly backup", type: "backup", class: "deferrable", durationHours: 3, deadline, computeUnits: 1, regionPreference: "any" },
  });
  assert.equal(created.status, 201, JSON.stringify(created.json));
  const wl = created.json.workload;
  assert.equal(wl.status, "queued");

  // Candidate windows carry Green Scores with separate cost/carbon components.
  const windows = await req(`/api/windows?workloadId=${wl.id}`, { cookie: login.cookie });
  assert.equal(windows.status, 200);
  assert.ok(windows.json.windows.length > 0);
  assert.ok(windows.json.windows.every((w) => Number.isInteger(w.costScore) && Number.isInteger(w.carbonScore)));

  // Schedule it: the best window must save BOTH money and CO2 vs running now.
  const sched = await req(`/api/workloads/${wl.id}/schedule`, { method: "POST", cookie: login.cookie });
  assert.equal(sched.status, 200, JSON.stringify(sched.json));
  assert.equal(sched.json.workload.status, "scheduled");
  assert.ok(sched.json.result.moneySaved > 0, `moneySaved=${sched.json.result.moneySaved}`);
  assert.ok(sched.json.result.co2AvoidedG > 0, `co2AvoidedG=${sched.json.result.co2AvoidedG}`);
  assert.ok(Number.isInteger(sched.json.result.costScore));
  assert.ok(Number.isInteger(sched.json.result.carbonScore));

  // Every seeded sample also schedules with positive savings on both axes.
  const samples = list1.json.workloads;
  for (const s of samples) {
    const r = await req(`/api/workloads/${s.id}/schedule`, { method: "POST", cookie: login.cookie });
    assert.equal(r.status, 200, `${s.name}: ${JSON.stringify(r.json)}`);
    assert.ok(r.json.result.moneySaved > 0, `${s.name}: moneySaved=${r.json.result.moneySaved}`);
    assert.ok(r.json.result.co2AvoidedG > 0, `${s.name}: co2AvoidedG=${r.json.result.co2AvoidedG}`);
  }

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

  // Re-scheduling creates a rescheduled alert.
  const resched = await req(`/api/workloads/${wl.id}/schedule`, { method: "POST", cookie: login.cookie });
  assert.equal(resched.status, 200);
  const alerts2 = await req("/api/alerts", { cookie: login.cookie });
  assert.ok(alerts2.json.alerts.some((a) => a.type === "rescheduled"));

  // Dashboard totals reflect the scheduled work.
  const dash = await req("/api/dashboard", { cookie: login.cookie });
  assert.equal(dash.status, 200);
  assert.ok(dash.json.totals.moneySaved > 0);
  assert.ok(dash.json.totals.co2AvoidedG > 0);
  assert.equal(dash.json.totals.scheduledCount, 6); // 5 samples + 1 created

  // Deadline enforcement via the API.
  const tooSoon = await req("/api/workloads", {
    method: "POST", cookie: login.cookie,
    body: { name: "Too soon", type: "batch", class: "deferrable", durationHours: 5, deadline: new Date(Date.now() + 2 * 3600_000).toISOString(), computeUnits: 1, regionPreference: "any" },
  });
  assert.equal(tooSoon.status, 400);
  assert.match(tooSoon.json.error, /Deadline is too soon/);

  // Change password, then log in with the new one.
  const cp = await req("/api/auth/change-password", {
    method: "POST", cookie: login.cookie, body: { currentPassword: "password123", newPassword: "newpassword456" },
  });
  assert.equal(cp.status, 200);
  const login2 = await req("/api/auth/login", { method: "POST", body: { email, password: "newpassword456" } });
  assert.equal(login2.status, 200);
});

test("per-user isolation: one user cannot see or touch another user's workloads", async () => {
  const a = await signupUser();
  const b = await signupUser();
  const created = await req("/api/workloads", {
    method: "POST", cookie: a.cookie,
    body: { name: "Private job", type: "batch", class: "deferrable", durationHours: 2, deadline: new Date(Date.now() + 48 * 3600_000).toISOString(), computeUnits: 1, regionPreference: "any" },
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

test("pages render: home, login, dashboard redirects when signed out", async () => {
  const home = await req("/");
  assert.equal(home.status, 200);
  assert.match(home.text, /CarbonShift/);
  assert.match(home.text, /compared with running now in your default region/);
  const dash = await req("/dashboard");
  assert.equal(dash.status, 302); // redirect to /login
});

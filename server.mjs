// CarbonShift server — plain Node.js, zero dependencies.
// Serves server-rendered pages + JSON APIs. Storage: Vercel Blob when
// BLOB_READ_WRITE_TOKEN is set, local JSON files under data/ otherwise.

import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { REGIONS, scheduleWorkload, candidateWindows, validateWorkload, round2 } from "./src/engine.mjs";
import { getIntensities, overridesFromIntensities } from "./src/carbon.mjs";
import { readCollection, writeCollection, storageKind } from "./src/store.mjs";
import {
  hashPassword, verifyPassword, newSessionToken, hashToken, sessionExpiry,
  sessionCookie, clearSessionCookie, parseCookies, newId, isValidEmail,
} from "./src/auth.mjs";
import { sampleWorkloads, defaultBudgets } from "./src/seed.mjs";
import { layout, pages } from "./src/views.mjs";

export const VERSION = "1.0.0";
const PORT = process.env.PORT || 3000;

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, "..");
const PUBLIC = path.join(ROOT, "public");

const MIME = {
  ".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8", ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml", ".png": "image/png", ".ico": "image/x-icon",
  ".webmanifest": "application/manifest+json",
};

// --- Carbon intensity cache (5 minutes) -----------------------------------
let intensityCache = { at: 0, data: null };
export async function currentIntensities(force = false) {
  if (!force && intensityCache.data && Date.now() - intensityCache.at < 5 * 60_000) {
    return intensityCache.data;
  }
  const data = await getIntensities();
  intensityCache = { at: Date.now(), data };
  return data;
}

// --- Helpers ---------------------------------------------------------------
function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Content-Length": Buffer.byteLength(body) });
  res.end(body);
}

function sendHtml(res, status, html) {
  res.writeHead(status, { "Content-Type": "text/html; charset=utf-8", "Content-Length": Buffer.byteLength(html) });
  res.end(html);
}

async function readJsonBody(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const raw = Buffer.concat(chunks).toString("utf8");
  if (!raw) return {};
  try { return JSON.parse(raw); } catch { throw Object.assign(new Error("Invalid JSON body"), { status: 400 }); }
}

function parseFormBody(raw) {
  const out = {};
  for (const [k, v] of new URLSearchParams(raw)) out[k] = v;
  return out;
}

async function readBody(req) {
  const ct = req.headers["content-type"] || "";
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const raw = Buffer.concat(chunks).toString("utf8");
  if (!raw) return {};
  if (ct.includes("application/json")) {
    try { return JSON.parse(raw); } catch { throw Object.assign(new Error("Invalid JSON body"), { status: 400 }); }
  }
  return parseFormBody(raw);
}

function err(res, status, message) {
  sendJson(res, status, { error: message });
}

function findUserBySession(users, token) {
  if (!token) return null;
  const tokenHash = hashToken(token);
  for (const user of Object.values(users)) {
    const s = (user.sessions || {})[tokenHash];
    if (s && new Date(s.expiresAt).getTime() > Date.now()) return user;
  }
  return null;
}

async function requireAuth(req, res) {
  const users = await readCollection("users");
  const token = parseCookies(req).cs_session;
  const user = findUserBySession(users, token);
  if (!user) { err(res, 401, "Not signed in"); return null; }
  return { users, user };
}

function publicUser(user) {
  return { id: user.id, name: user.name, email: user.email, defaultRegion: user.defaultRegion, createdAt: user.createdAt };
}

function addHistory(workload, action, detail) {
  workload.history = workload.history || [];
  workload.history.push({ at: new Date().toISOString(), action, detail });
  return workload;
}

async function seedIfNeeded(userId) {
  const workloads = await readCollection("workloads");
  const mine = Object.values(workloads).filter((w) => w.userId === userId);
  const users = await readCollection("users");
  const user = users[userId];
  if (mine.length === 0 && user && !user.seeded) {
    const samples = sampleWorkloads();
    for (const s of samples) {
      s.userId = userId;
      workloads[s.id] = addHistory(s, "created", "Sample workload added on first sign-in");
    }
    await writeCollection("workloads", workloads);
    user.seeded = true;
    await writeCollection("users", users);
  }
}

async function createAlert(userId, type, title, message) {
  const alerts = await readCollection("alerts");
  const alert = {
    id: newId("al"), userId, type, title, message,
    read: false, createdAt: new Date().toISOString(),
  };
  alerts[alert.id] = alert;
  await writeCollection("alerts", alerts);
  return alert;
}

// Budget usage from scheduled + completed workloads this month.
function budgetUsage(workloads, userId) {
  const now = new Date();
  const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  let moneyUsed = 0;
  let carbonKgUsed = 0;
  for (const w of Object.values(workloads)) {
    if (w.userId !== userId) continue;
    if (!["scheduled", "completed"].includes(w.status)) continue;
    if (!w.costScheduled && !w.co2ScheduledG) continue;
    const when = w.scheduledWindow ? new Date(w.scheduledWindow.startISO) : new Date(w.createdAt);
    if (when < monthStart) continue;
    moneyUsed += w.costScheduled || 0;
    carbonKgUsed += (w.co2ScheduledG || 0) / 1000;
  }
  return { moneyUsed: round2(moneyUsed), carbonKgUsed: round2(carbonKgUsed) };
}

async function checkBudgetAlerts(userId) {
  const [budgets, workloads] = await Promise.all([readCollection("budgets"), readCollection("workloads")]);
  const budget = budgets[userId] || defaultBudgets();
  const usage = budgetUsage(workloads, userId);
  const moneyPct = budget.moneyBudgetUsd > 0 ? (usage.moneyUsed / budget.moneyBudgetUsd) * 100 : 0;
  const carbonPct = budget.carbonBudgetKg > 0 ? (usage.carbonKgUsed / budget.carbonBudgetKg) * 100 : 0;
  const created = [];
  const level = (pct) => (pct >= 100 ? 100 : pct >= 80 ? 80 : 0);
  const moneyLevel = level(moneyPct);
  const carbonLevel = level(carbonPct);
  if (moneyLevel > (budget.moneyAlertLevel || 0)) {
    created.push(await createAlert(userId, moneyLevel >= 100 ? "budget-exceeded" : "budget-warning",
      moneyLevel >= 100 ? "Money budget exceeded" : "Money budget 80% used",
      `You have used $${usage.moneyUsed.toFixed(2)} of your $${budget.moneyBudgetUsd.toFixed(2)} monthly money budget (${Math.round(moneyPct)}%).`));
  }
  if (carbonLevel > (budget.carbonAlertLevel || 0)) {
    created.push(await createAlert(userId, carbonLevel >= 100 ? "budget-exceeded" : "budget-warning",
      carbonLevel >= 100 ? "Carbon budget exceeded" : "Carbon budget 80% used",
      `You have used ${usage.carbonKgUsed.toFixed(2)} kg of your ${budget.carbonBudgetKg.toFixed(2)} kg monthly carbon budget (${Math.round(carbonPct)}%).`));
  }
  if (moneyLevel !== (budget.moneyAlertLevel || 0) || carbonLevel !== (budget.carbonAlertLevel || 0)) {
    budget.moneyAlertLevel = moneyLevel;
    budget.carbonAlertLevel = carbonLevel;
    budgets[userId] = budget;
    await writeCollection("budgets", budgets);
  }
  return created;
}

// --- API handlers ----------------------------------------------------------
async function apiAuthSignup(req, res) {
  const body = await readBody(req);
  const name = (body.name || "").trim();
  const email = (body.email || "").trim().toLowerCase();
  const password = body.password || "";
  const defaultRegion = body.defaultRegion || "ap-southeast-1";
  if (!name) return err(res, 400, "Name is required");
  if (!isValidEmail(email)) return err(res, 400, "Enter a valid email address");
  if (password.length < 8) return err(res, 400, "Password must be at least 8 characters");
  if (!REGIONS[defaultRegion]) return err(res, 400, "Invalid default region");
  const users = await readCollection("users");
  if (Object.values(users).some((u) => u.email === email)) return err(res, 400, "An account with this email already exists");
  const user = {
    id: newId("u"), name, email, passwordHash: hashPassword(password),
    defaultRegion, createdAt: new Date().toISOString(), sessions: {}, seeded: false,
  };
  const token = newSessionToken();
  user.sessions[hashToken(token)] = { createdAt: new Date().toISOString(), expiresAt: sessionExpiry() };
  users[user.id] = user;
  await writeCollection("users", users);
  await seedIfNeeded(user.id);
  res.writeHead(201, { "Content-Type": "application/json", "Set-Cookie": sessionCookie(token) });
  res.end(JSON.stringify({ user: publicUser(user) }));
}

async function apiAuthLogin(req, res) {
  const body = await readBody(req);
  const email = (body.email || "").trim().toLowerCase();
  const password = body.password || "";
  const users = await readCollection("users");
  const user = Object.values(users).find((u) => u.email === email);
  if (!user || !verifyPassword(password, user.passwordHash)) {
    return err(res, 401, "Incorrect email or password");
  }
  const token = newSessionToken();
  user.sessions = user.sessions || {};
  user.sessions[hashToken(token)] = { createdAt: new Date().toISOString(), expiresAt: sessionExpiry() };
  await writeCollection("users", users);
  await seedIfNeeded(user.id);
  res.writeHead(200, { "Content-Type": "application/json", "Set-Cookie": sessionCookie(token) });
  res.end(JSON.stringify({ user: publicUser(user) }));
}

async function apiAuthLogout(req, res) {
  const token = parseCookies(req).cs_session;
  if (token) {
    const users = await readCollection("users");
    const user = findUserBySession(users, token);
    if (user) {
      delete user.sessions[hashToken(token)];
      await writeCollection("users", users);
    }
  }
  res.writeHead(200, { "Content-Type": "application/json", "Set-Cookie": clearSessionCookie() });
  res.end(JSON.stringify({ ok: true }));
}

async function apiAuthChangePassword(req, res) {
  const auth = await requireAuth(req, res);
  if (!auth) return;
  const { users, user } = auth;
  const body = await readBody(req);
  if (!verifyPassword(body.currentPassword || "", user.passwordHash)) return err(res, 400, "Current password is incorrect");
  if ((body.newPassword || "").length < 8) return err(res, 400, "New password must be at least 8 characters");
  user.passwordHash = hashPassword(body.newPassword);
  await writeCollection("users", users);
  sendJson(res, 200, { ok: true });
}

async function apiAuthDeleteAccount(req, res) {
  const auth = await requireAuth(req, res);
  if (!auth) return;
  const { users, user } = auth;
  const body = await readBody(req);
  if (!verifyPassword(body.password || "", user.passwordHash)) return err(res, 400, "Password is incorrect");
  delete users[user.id];
  await writeCollection("users", users);
  const workloads = await readCollection("workloads");
  for (const [id, w] of Object.entries(workloads)) if (w.userId === user.id) delete workloads[id];
  await writeCollection("workloads", workloads);
  const budgets = await readCollection("budgets");
  delete budgets[user.id];
  await writeCollection("budgets", budgets);
  const alerts = await readCollection("alerts");
  for (const [id, a] of Object.entries(alerts)) if (a.userId === user.id) delete alerts[id];
  await writeCollection("alerts", alerts);
  res.writeHead(200, { "Content-Type": "application/json", "Set-Cookie": clearSessionCookie() });
  res.end(JSON.stringify({ ok: true }));
}

async function apiAuthMe(req, res, auth) {
  sendJson(res, 200, { user: publicUser(auth.user) });
}

async function apiProfileUpdate(req, res, auth) {
  const { users, user } = auth;
  const body = await readBody(req);
  const name = (body.name || "").trim();
  if (!name) return err(res, 400, "Name is required");
  if (body.defaultRegion && !REGIONS[body.defaultRegion]) return err(res, 400, "Invalid default region");
  user.name = name;
  if (body.defaultRegion) user.defaultRegion = body.defaultRegion;
  await writeCollection("users", users);
  sendJson(res, 200, { user: publicUser(user) });
}

function sanitizeWorkloadInput(body) {
  return {
    name: (body.name || "").trim(),
    type: body.type,
    class: body.class,
    durationHours: Number(body.durationHours),
    deadline: body.deadline ? new Date(body.deadline).toISOString() : null,
    computeUnits: body.computeUnits === undefined || body.computeUnits === "" ? 1 : Number(body.computeUnits),
    regionPreference: body.regionPreference || "any",
  };
}

async function apiWorkloadsList(req, res, auth) {
  const workloads = await readCollection("workloads");
  const mine = Object.values(workloads)
    .filter((w) => w.userId === auth.user.id)
    .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
  sendJson(res, 200, { workloads: mine });
}

async function apiWorkloadsCreate(req, res, auth) {
  const body = await readBody(req);
  const input = sanitizeWorkloadInput(body);
  try { validateWorkload({ ...input, deadline: input.deadline || undefined }); } catch (e) { return err(res, 400, e.message); }
  if (input.class === "deferrable") {
    const d = new Date(input.deadline);
    if (d.getTime() < Date.now() + input.durationHours * 3600_000) {
      return err(res, 400, `Deadline is too soon: the workload needs ${input.durationHours} hour(s) but the deadline is before now + ${input.durationHours} hour(s). Pick a later deadline or shorten the duration.`);
    }
  }
  const now = new Date().toISOString();
  const workload = {
    id: newId("wl"), userId: auth.user.id, ...input, status: "queued", sample: false,
    createdAt: now, scheduledWindow: null, greenScore: null, costScore: null, carbonScore: null,
    costNow: null, costScheduled: null, co2NowG: null, co2ScheduledG: null,
    moneySaved: null, co2AvoidedG: null, history: [],
  };
  addHistory(workload, "created", `Workload created (${workload.class}, ${workload.durationHours}h)`);
  const workloads = await readCollection("workloads");
  workloads[workload.id] = workload;
  await writeCollection("workloads", workloads);
  sendJson(res, 201, { workload });
}

async function getOwnWorkload(req, res, auth, id) {
  const workloads = await readCollection("workloads");
  const w = workloads[id];
  if (!w || w.userId !== auth.user.id) { err(res, 404, "Workload not found"); return null; }
  return { workloads, workload: w };
}

async function apiWorkloadGet(req, res, auth, id) {
  const found = await getOwnWorkload(req, res, auth, id);
  if (!found) return;
  sendJson(res, 200, { workload: found.workload });
}

async function apiWorkloadUpdate(req, res, auth, id) {
  const found = await getOwnWorkload(req, res, auth, id);
  if (!found) return;
  const { workloads, workload } = found;
  const body = await readBody(req);
  const input = sanitizeWorkloadInput({ ...workload, ...body });
  try { validateWorkload({ ...input, deadline: input.deadline || undefined }); } catch (e) { return err(res, 400, e.message); }
  Object.assign(workload, input, { status: "queued", scheduledWindow: null, greenScore: null, costScore: null, carbonScore: null, costNow: null, costScheduled: null, co2NowG: null, co2ScheduledG: null, moneySaved: null, co2AvoidedG: null });
  addHistory(workload, "updated", "Workload edited; schedule cleared — schedule it again");
  workloads[id] = workload;
  await writeCollection("workloads", workloads);
  sendJson(res, 200, { workload });
}

async function apiWorkloadDelete(req, res, auth, id) {
  const found = await getOwnWorkload(req, res, auth, id);
  if (!found) return;
  delete found.workloads[id];
  await writeCollection("workloads", found.workloads);
  sendJson(res, 200, { ok: true });
}

async function apiWorkloadSchedule(req, res, auth, id) {
  const found = await getOwnWorkload(req, res, auth, id);
  if (!found) return;
  const { workloads, workload } = found;
  const wasScheduled = workload.status === "scheduled" && workload.scheduledWindow;
  let result;
  try {
    const intensities = await currentIntensities();
    const overrides = overridesFromIntensities(intensities);
    result = scheduleWorkload(workload, { now: new Date(), overrides, defaultRegion: auth.user.defaultRegion || "ap-southeast-1" });
    workload.carbonSource = intensities.values[result.region]?.source || "reference";
    workload.carbonLiveAvailable = intensities.liveAvailable;
  } catch (e) {
    return err(res, 400, e.message);
  }
  workload.scheduledWindow = { region: result.region, startISO: result.startISO, endISO: result.endISO };
  workload.greenScore = result.greenScore;
  workload.costScore = result.costScore;
  workload.carbonScore = result.carbonScore;
  workload.costNow = result.costNow;
  workload.co2NowG = result.co2NowG;
  workload.costScheduled = result.costScheduled;
  workload.co2ScheduledG = result.co2ScheduledG;
  workload.moneySaved = result.moneySaved;
  workload.co2AvoidedG = result.co2AvoidedG;
  workload.status = "scheduled";
  addHistory(workload, wasScheduled ? "rescheduled" : "scheduled",
    `${wasScheduled ? "Re-scheduled" : "Scheduled"} in ${REGIONS[result.region].label} from ${result.startISO} to ${result.endISO} · Green Score ${result.greenScore} · saved $${result.moneySaved.toFixed(2)} and ${result.co2AvoidedG} g CO₂ vs running now`);
  workloads[id] = workload;
  await writeCollection("workloads", workloads);
  if (wasScheduled) {
    await createAlert(auth.user.id, "rescheduled", "Workload rescheduled",
      `"${workload.name}" was rescheduled to ${REGIONS[result.region].label} starting ${new Date(result.startISO).toLocaleString()} (Green Score ${result.greenScore}).`);
  }
  await checkBudgetAlerts(auth.user.id);
  sendJson(res, 200, { workload, result });
}

async function apiWorkloadComplete(req, res, auth, id) {
  const found = await getOwnWorkload(req, res, auth, id);
  if (!found) return;
  const { workloads, workload } = found;
  if (workload.status !== "scheduled" && workload.status !== "running") {
    return err(res, 400, "Only a scheduled or running workload can be completed");
  }
  workload.status = "completed";
  addHistory(workload, "completed", "Workload marked completed");
  workloads[id] = workload;
  await writeCollection("workloads", workloads);
  await checkBudgetAlerts(auth.user.id);
  sendJson(res, 200, { workload });
}

async function apiWindows(req, res, auth, url) {
  const workloadId = url.searchParams.get("workloadId");
  if (!workloadId) return err(res, 400, "workloadId is required");
  const found = await getOwnWorkload(req, res, auth, workloadId);
  if (!found) return;
  const { workload } = found;
  if (workload.class === "urgent") {
    return sendJson(res, 200, { workloadId, windows: [], note: "Urgent workloads run immediately in the lowest-carbon region; there are no candidate windows." });
  }
  try {
    const intensities = await currentIntensities();
    const overrides = overridesFromIntensities(intensities);
    const windows = candidateWindows(workload, { now: new Date(), overrides });
    sendJson(res, 200, {
      workloadId,
      windows: windows.slice(0, 60),
      totalWindows: windows.length,
      carbon: Object.fromEntries(Object.entries(intensities.values).map(([r, v]) => [r, { intensity: v.intensity, source: v.source }])),
      liveAvailable: intensities.liveAvailable,
      liveErrors: intensities.liveErrors,
    });
  } catch (e) {
    return err(res, 400, e.message);
  }
}

async function apiBudgetsGet(req, res, auth) {
  const [budgets, workloads] = await Promise.all([readCollection("budgets"), readCollection("workloads")]);
  const budget = budgets[auth.user.id] || defaultBudgets();
  const usage = budgetUsage(workloads, auth.user.id);
  sendJson(res, 200, {
    budgets: { moneyBudgetUsd: budget.moneyBudgetUsd, carbonBudgetKg: budget.carbonBudgetKg },
    usage,
    moneyPct: budget.moneyBudgetUsd > 0 ? round2((usage.moneyUsed / budget.moneyBudgetUsd) * 100) : 0,
    carbonPct: budget.carbonBudgetKg > 0 ? round2((usage.carbonKgUsed / budget.carbonBudgetKg) * 100) : 0,
  });
}

async function apiBudgetsPut(req, res, auth) {
  const body = await readBody(req);
  const moneyBudgetUsd = Number(body.moneyBudgetUsd);
  const carbonBudgetKg = Number(body.carbonBudgetKg);
  if (!Number.isFinite(moneyBudgetUsd) || moneyBudgetUsd < 0) return err(res, 400, "Money budget must be 0 or more");
  if (!Number.isFinite(carbonBudgetKg) || carbonBudgetKg < 0) return err(res, 400, "Carbon budget must be 0 or more");
  const budgets = await readCollection("budgets");
  const prev = budgets[auth.user.id] || defaultBudgets();
  budgets[auth.user.id] = {
    moneyBudgetUsd, carbonBudgetKg,
    moneyAlertLevel: prev.moneyAlertLevel || 0, carbonAlertLevel: prev.carbonAlertLevel || 0,
    updatedAt: new Date().toISOString(),
  };
  await writeCollection("budgets", budgets);
  await checkBudgetAlerts(auth.user.id);
  sendJson(res, 200, { budgets: { moneyBudgetUsd, carbonBudgetKg } });
}

async function apiAlertsList(req, res, auth) {
  const alerts = await readCollection("alerts");
  const mine = Object.values(alerts)
    .filter((a) => a.userId === auth.user.id)
    .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
  sendJson(res, 200, { alerts: mine, unread: mine.filter((a) => !a.read).length });
}

async function apiAlertRead(req, res, auth, id) {
  const alerts = await readCollection("alerts");
  const alert = alerts[id];
  if (!alert || alert.userId !== auth.user.id) return err(res, 404, "Alert not found");
  alert.read = true;
  await writeCollection("alerts", alerts);
  sendJson(res, 200, { alert });
}

async function apiDashboard(req, res, auth) {
  const [workloads, budgets] = await Promise.all([readCollection("workloads"), readCollection("budgets")]);
  const mine = Object.values(workloads).filter((w) => w.userId === auth.user.id);
  const scheduled = mine.filter((w) => ["scheduled", "completed"].includes(w.status));
  const moneySaved = round2(mine.reduce((s, w) => s + (w.moneySaved || 0), 0));
  const co2Avoided = round2(mine.reduce((s, w) => s + (w.co2AvoidedG || 0), 0));
  const scored = mine.filter((w) => typeof w.greenScore === "number");
  const avgGreenScore = scored.length ? Math.round(scored.reduce((s, w) => s + w.greenScore, 0) / scored.length) : null;
  // Per-day series (last 14 days) from scheduled windows.
  const days = {};
  for (let i = 13; i >= 0; i--) {
    const d = new Date();
    d.setUTCDate(d.getUTCDate() - i);
    days[d.toISOString().slice(0, 10)] = { date: d.toISOString().slice(0, 10), cost: 0, co2Avoided: 0 };
  }
  for (const w of scheduled) {
    if (!w.scheduledWindow) continue;
    const day = w.scheduledWindow.startISO.slice(0, 10);
    if (days[day]) {
      days[day].cost = round2(days[day].cost + (w.costScheduled || 0));
      days[day].co2Avoided = round2(days[day].co2Avoided + (w.co2AvoidedG || 0));
    }
  }
  const budget = budgets[auth.user.id] || defaultBudgets();
  const usage = budgetUsage(workloads, auth.user.id);
  const intensities = await currentIntensities();
  sendJson(res, 200, {
    totals: { moneySaved, co2AvoidedG: co2Avoided, scheduledCount: scheduled.length, workloadCount: mine.length, avgGreenScore },
    workloads: mine.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt)),
    daily: Object.values(days),
    budgets: { moneyBudgetUsd: budget.moneyBudgetUsd, carbonBudgetKg: budget.carbonBudgetKg, usage },
    carbon: {
      values: Object.fromEntries(Object.entries(intensities.values).map(([r, v]) => [r, { intensity: v.intensity, source: v.source }])),
      liveAvailable: intensities.liveAvailable,
      liveErrors: intensities.liveErrors,
    },
  });
}

async function apiHealth(req, res) {
  let londonSource = "reference";
  try {
    const intensities = await currentIntensities();
    londonSource = intensities.values["eu-west-2"]?.source || "reference";
  } catch { /* health stays up; london stays reference */ }
  sendJson(res, 200, { ok: true, version: VERSION, storage: storageKind(), carbon: { london: londonSource } });
}

async function apiExport(req, res, auth) {
  const [workloads, budgets, alerts] = await Promise.all([
    readCollection("workloads"), readCollection("budgets"), readCollection("alerts"),
  ]);
  const mine = Object.values(workloads).filter((w) => w.userId === auth.user.id);
  sendJson(res, 200, {
    exportedAt: new Date().toISOString(),
    user: publicUser(auth.user),
    workloads: mine,
    budgets: budgets[auth.user.id] || defaultBudgets(),
    alerts: Object.values(alerts).filter((a) => a.userId === auth.user.id),
  });
}

async function apiResetSample(req, res, auth) {
  const workloads = await readCollection("workloads");
  for (const [id, w] of Object.entries(workloads)) {
    if (w.userId === auth.user.id && w.sample) delete workloads[id];
  }
  const samples = sampleWorkloads();
  for (const s of samples) {
    s.userId = auth.user.id;
    workloads[s.id] = addHistory(s, "created", "Sample workload added by reset");
  }
  await writeCollection("workloads", workloads);
  sendJson(res, 200, { ok: true, count: samples.length });
}

// --- Page rendering --------------------------------------------------------
async function pageUser(req) {
  const users = await readCollection("users");
  const user = findUserBySession(users, parseCookies(req).cs_session);
  if (!user) return { user: null, unreadCount: 0 };
  const alerts = await readCollection("alerts");
  const unreadCount = Object.values(alerts).filter((a) => a.userId === user.id && !a.read).length;
  return { user, unreadCount };
}

function redirect(res, location) {
  res.writeHead(302, { Location: location });
  res.end();
}

async function renderPage(req, res, pageKey, title, bodyFn, { authRequired = false } = {}) {
  const { user, unreadCount } = await pageUser(req);
  if (authRequired && !user) return redirect(res, "/login");
  if ((pageKey === "login" || pageKey === "signup") && user) return redirect(res, "/dashboard");
  const body = typeof bodyFn === "function" ? bodyFn() : bodyFn;
  sendHtml(res, 200, layout({ title, body, user, unreadCount, page: pageKey }));
}

async function homeSnapshot() {
  try {
    const intensities = await currentIntensities();
    const london = intensities.values["eu-west-2"];
    const ireland = intensities.values["eu-west-1"];
    const label = (v) => (v.source === "reference" ? "reference data" : v.source === "live-uk" ? "live UK grid data" : "live Electricity Maps data");
    const note = intensities.liveAvailable
      ? "Live grid data available — live values are labelled live."
      : "Live data unavailable — showing reference data.";
    return `<div class="snapshot-card"><span class="snapshot-label">London grid now</span><strong>${london.intensity} gCO₂/kWh</strong><span class="snapshot-src">${label(london)}</span></div>
<div class="snapshot-card"><span class="snapshot-label">Ireland grid now</span><strong>${ireland.intensity} gCO₂/kWh</strong><span class="snapshot-src">${label(ireland)}</span></div>
<div class="snapshot-card"><span class="snapshot-label">Greenest region now</span><strong>${Object.entries(intensities.values).sort((a, b) => a[1].intensity - b[1].intensity)[0][0]} · ${REGIONS[Object.entries(intensities.values).sort((a, b) => a[1].intensity - b[1].intensity)[0][0]].name}</strong><span class="snapshot-src">${note}</span></div>`;
  } catch {
    return `<div class="snapshot-card"><span class="snapshot-label">Grid data</span><strong>Reference data</strong><span class="snapshot-src">Live data unavailable — showing reference data.</span></div>`;
  }
}

// --- Static files ----------------------------------------------------------
async function serveStatic(req, res, pathname) {
  const filePath = path.join(PUBLIC, pathname === "/" ? "index.html" : pathname);
  if (!filePath.startsWith(PUBLIC)) return err(res, 404, "Not found");
  try {
    const data = await fs.promises.readFile(filePath);
    const ext = path.extname(filePath);
    res.writeHead(200, { "Content-Type": MIME[ext] || "application/octet-stream", "Content-Length": data.length });
    res.end(data);
  } catch {
    err(res, 404, "Not found");
  }
}

// --- Router ----------------------------------------------------------------
export function createServer() {
  return http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, `http://${req.headers.host || "localhost"}`);
      const pathname = url.pathname;
      const method = req.method;

      // Health + auth APIs (public)
      if (pathname === "/api/health" && method === "GET") return apiHealth(req, res);
      if (pathname === "/api/auth/signup" && method === "POST") return apiAuthSignup(req, res);
      if (pathname === "/api/auth/login" && method === "POST") return apiAuthLogin(req, res);
      if (pathname === "/api/auth/logout" && method === "POST") return apiAuthLogout(req, res);

      // Authenticated APIs
      if (pathname.startsWith("/api/")) {
        const auth = await requireAuth(req, res);
        if (!auth) return;
        if (pathname === "/api/auth/me" && method === "GET") return apiAuthMe(req, res, auth);
        if (pathname === "/api/auth/me" && method === "PUT") return apiProfileUpdate(req, res, auth);
        if (pathname === "/api/auth/change-password" && method === "POST") return apiAuthChangePassword(req, res);
        if (pathname === "/api/auth/delete-account" && method === "POST") return apiAuthDeleteAccount(req, res);
        if (pathname === "/api/workloads" && method === "GET") return apiWorkloadsList(req, res, auth);
        if (pathname === "/api/workloads" && method === "POST") return apiWorkloadsCreate(req, res, auth);
        if (pathname === "/api/windows" && method === "GET") return apiWindows(req, res, auth, url);
        if (pathname === "/api/budgets" && method === "GET") return apiBudgetsGet(req, res, auth);
        if (pathname === "/api/budgets" && method === "PUT") return apiBudgetsPut(req, res, auth);
        if (pathname === "/api/alerts" && method === "GET") return apiAlertsList(req, res, auth);
        if (pathname === "/api/dashboard" && method === "GET") return apiDashboard(req, res, auth);
        if (pathname === "/api/export" && method === "GET") return apiExport(req, res, auth);
        if (pathname === "/api/settings/reset-sample" && method === "POST") return apiResetSample(req, res, auth);
        if (pathname === "/api/contact" && method === "POST") {
          const body = await readBody(req);
          if (!body.name || !isValidEmail(body.email || "") || !body.message) return err(res, 400, "Name, a valid email, and a message are required");
          return sendJson(res, 200, { ok: true });
        }
        const wlMatch = pathname.match(/^\/api\/workloads\/([^/]+)(\/schedule|\/complete)?$/);
        if (wlMatch) {
          const [, id, action] = wlMatch;
          if (!action && method === "GET") return apiWorkloadGet(req, res, auth, id);
          if (!action && method === "PUT") return apiWorkloadUpdate(req, res, auth, id);
          if (!action && method === "DELETE") return apiWorkloadDelete(req, res, auth, id);
          if (action === "/schedule" && method === "POST") return apiWorkloadSchedule(req, res, auth, id);
          if (action === "/complete" && method === "POST") return apiWorkloadComplete(req, res, auth, id);
        }
        const alMatch = pathname.match(/^\/api\/alerts\/([^/]+)\/read$/);
        if (alMatch && method === "POST") return apiAlertRead(req, res, auth, alMatch[1]);
        return err(res, 404, "API route not found");
      }

      // Static assets
      if (pathname === "/favicon.svg" || pathname === "/manifest.json" || pathname === "/sw.js" ||
          pathname === "/style.css" || pathname === "/app.js" || pathname.startsWith("/icons/")) {
        return serveStatic(req, res, pathname);
      }

      // Pages
      if (method !== "GET") return err(res, 404, "Not found");
      switch (pathname) {
        case "/":
          return renderPage(req, res, "home", "Carbon-aware cloud workload scheduling",
            pages.home(await homeSnapshot()));
        case "/signup": return renderPage(req, res, "signup", "Create account", pages.signup());
        case "/login": return renderPage(req, res, "login", "Log in", pages.login());
        case "/dashboard": return renderPage(req, res, "dashboard", "Dashboard", pages.dashboard(), { authRequired: true });
        case "/workloads": return renderPage(req, res, "workloads", "Workloads", pages.workloads(), { authRequired: true });
        case "/schedule": return renderPage(req, res, "schedule", "Schedule / Queue", pages.schedule(), { authRequired: true });
        case "/budgets": return renderPage(req, res, "budgets", "Budgets", pages.budgets(), { authRequired: true });
        case "/alerts": return renderPage(req, res, "alerts", "Alerts", pages.alerts(), { authRequired: true });
        case "/history": return renderPage(req, res, "history", "History", pages.history(), { authRequired: true });
        case "/settings": return renderPage(req, res, "settings", "Settings", pages.settings(), { authRequired: true });
        case "/privacy": return renderPage(req, res, "privacy", "Privacy Policy", pages.privacy());
        case "/terms": return renderPage(req, res, "terms", "Terms of Service", pages.terms());
        case "/contact": return renderPage(req, res, "contact", "Contact & About", pages.contact());
        default: {
          const detail = pathname.match(/^\/workloads\/([^/]+)$/);
          if (detail) {
            return renderPage(req, res, "workload-detail", "Workload",
              pages.workloadDetail(detail[1]), { authRequired: true });
          }
          return sendHtml(res, 404, layout({ title: "Page not found", body: `<section class="page-head"><h1>Page not found</h1><p class="muted">That page does not exist. <a href="/">Go home</a></p></section>`, page: "404" }));
        }
      }
    } catch (e) {
      console.error(e);
      if (!res.headersSent) err(res, e.status || 500, e.message || "Server error");
    }
  });
}

if (import.meta.url === `file://${process.argv[1]}`) {
  createServer().listen(PORT, () => {
    console.log(`CarbonShift v${VERSION} listening on http://localhost:${PORT} (storage: ${storageKind()})`);
  });
}

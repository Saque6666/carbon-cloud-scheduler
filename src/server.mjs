// CarbonShift server — plain Node.js, zero dependencies.
// Serves server-rendered pages + JSON APIs. Storage: Vercel Blob when
// BLOB_READ_WRITE_TOKEN is set, local JSON files under data/ otherwise.

import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { REGIONS, INSTANCE_TYPES, scheduleWorkload, candidateWindows, validateWorkload, round2, loadPriceTable, priceTableMeta } from "./engine.mjs";
import { getIntensities, overridesFromIntensities } from "./carbon.mjs";
import { readCollection, writeCollection, storageKind, enterFirebaseContext, runWithFirebase, firebaseDeleteUserData } from "./store.mjs";
import {
  firebaseEnabled, fbSignUp, fbSignIn, fbLookup, fbSendVerification,
  fbSendPasswordReset,
  fbChangePassword, fbDeleteAccount, fbRefreshToken, fsCreatePublicDoc,
} from "./firebase.mjs";
import {
  hashPassword, verifyPassword, newSessionToken, hashToken, sessionExpiry,
  sessionCookie, clearSessionCookie, parseCookies, newId, isValidEmail,
  validatePassword,
} from "./auth.mjs";
import { exampleWorkflows, defaultBudgets } from "./seed.mjs";
import { TIMEZONES } from "./timezone.mjs";
import { layout, pages } from "./views.mjs";
import { uploadBilling, billingSummary, billingLines, billingExportCsv, allocationSummary, allocationFields } from "./api-billing.mjs";
import { methodologyDoc, reconciliation } from "./api-methodology.mjs";
import { listRecommendations, recommendationAction as recommendationActionHandler, recordActual } from "./api-recommendations.mjs";
import { budgetsWithForecast, detectAndStore, listAnomalies, anomalyAction } from "./api-budgets-anomalies.mjs";
import { getConnections, saveAwsConnection, listMembers, inviteMember, setMemberRole, removeMember, googleSignIn, auditExportCsv } from "./api-security.mjs";
import { assertRole } from "./rbac.mjs";
import { runBacktest } from "./backtest.mjs";
import { dryRunSchedule } from "./engine.mjs";
import { forecastBreach } from "./budget-forecast.mjs";
import { METHODOLOGY_VERSION } from "./methodology.mjs";

export const VERSION = "1.0.0";
const PORT = process.env.PORT || 3000;

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, "..");
const PUBLIC = path.join(ROOT, "public");

// --- Security --------------------------------------------------------------
// Headers applied to every response (pages, APIs, static files).
const SECURITY_HEADERS = {
  "Strict-Transport-Security": "max-age=31536000; includeSubDomains",
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "strict-origin-when-cross-origin",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
  "Content-Security-Policy":
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; " +
    "img-src 'self' data:; font-src 'self'; connect-src 'self'; " +
    "frame-ancestors 'none'; base-uri 'self'; form-action 'self'",
};

// Per-process, in-memory rate limiting for the auth endpoints. (On Vercel
// each function instance keeps its own counters; the limits still blunt
// credential-stuffing bursts. A shared store would be needed for exact
// global counts across instances.)
const rateLimits = new Map();
function rateLimitExceeded(key, max, windowMs) {
  const now = Date.now();
  const entry = rateLimits.get(key);
  if (!entry || now > entry.resetAt) {
    rateLimits.set(key, { count: 1, resetAt: now + windowMs });
    return false;
  }
  entry.count += 1;
  return entry.count > max;
}
function rateLimitReset(key) {
  rateLimits.delete(key);
}
function clientIp(req) {
  const fwd = req.headers["x-forwarded-for"];
  if (fwd) return String(fwd).split(",")[0].trim().slice(0, 64);
  return (req.socket?.remoteAddress || "").slice(0, 64);
}

const MIME = {
  ".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8", ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml", ".png": "image/png", ".ico": "image/x-icon",
  ".webmanifest": "application/manifest+json", ".webp": "image/webp",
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

// Human-readable UTC timestamp for server-generated text (history, audit,
// alerts): "29 Dec 2026, 11:00 UTC". Never embed a raw ISO string in text
// the UI renders — the browser formats its own timestamps in the user's
// timezone, server text cannot, so it uses UTC and says so.
function fmtUTC(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso ?? "");
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: "UTC", day: "numeric", month: "short", year: "numeric",
    hour: "2-digit", minute: "2-digit", hour12: false,
  }).format(d) + " UTC";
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

const MAX_BODY_BYTES = 1_000_000;
async function readBody(req) {
  const ct = req.headers["content-type"] || "";
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) throw Object.assign(new Error("Request body too large"), { status: 413 });
    chunks.push(chunk);
  }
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

// Sessions live in the Blob/local "sessions" collection in both modes, keyed
// by token hash: { userId, createdAt, expiresAt, fbIdToken?, fbRefreshToken?,
// fbTokenExpiry? }. In Firebase mode the session yields the Firebase tokens
// the server needs for Firestore; the ID token is refreshed when it is about
// to expire, and the Firebase context is set for the rest of the request.
// Resolve the signed-in user from the session cookie. Shared by the API
// auth guard and by page rendering (header nav + alert badge). Returns null
// when there is no valid session. In Firebase mode a stale ID token is
// refreshed from the stored refresh token, and the Firebase context is set
// for the rest of the request.
async function loadSessionUser(req) {
  const token = parseCookies(req).cs_session;
  if (!token) return null;
  const sessions = await readCollection("sessions");
  const session = sessions[hashToken(token)];
  if (!session || new Date(session.expiresAt).getTime() <= Date.now()) return null;
  let fb = null;
  if (firebaseEnabled()) {
    let idToken = session.fbIdToken;
    const expiryMs = (session.fbTokenExpiry || 0) * 1000;
    if (!idToken || !session.fbRefreshToken || expiryMs < Date.now() + 60_000) {
      if (!session.fbRefreshToken) return null;
      try {
        const refreshed = await fbRefreshToken(session.fbRefreshToken);
        idToken = refreshed.idToken;
        session.fbIdToken = refreshed.idToken;
        session.fbRefreshToken = refreshed.refreshToken;
        session.fbTokenExpiry = Math.floor(Date.now() / 1000) + refreshed.expiresIn;
        sessions[hashToken(token)] = session;
        await writeCollection("sessions", sessions);
      } catch {
        return null;
      }
    }
    fb = { uid: session.userId, idToken };
    enterFirebaseContext(fb);
  }
  const users = await readCollection("users");
  const user = users[session.userId];
  if (!user) return null;
  // The profile's emailVerified flag is written at signup (false) and at
  // login — but a user who verifies while already signed in (session from
  // signup) would keep a stale false flag and stay blocked by the
  // scheduling gate until they logged out and back in. Refresh it from
  // Firebase Auth whenever the stored flag is false, so verification takes
  // effect on the very next request. A failed lookup keeps the stored flag
  // — it never breaks the request — and once verified no lookup is needed.
  if (firebaseEnabled() && fb && user.emailVerified === false) {
    try {
      const info = await fbLookup(fb.idToken);
      if (info?.emailVerified) {
        user.emailVerified = true;
        await runWithFirebase(fb, () => writeCollection("users", { [user.id]: user }));
      }
    } catch { /* stored flag stands */ }
  }
  return { user, fb, sessionToken: token };
}

async function requireAuth(req, res) {
  const auth = await loadSessionUser(req);
  if (!auth) { err(res, 401, "Not signed in"); return null; }
  return auth;
}

// RBAC (M10): resolve the caller's role from the org members list and
// enforce the permission matrix in src/rbac.mjs. A fresh account with no
// members yet is owned by its creator (role "owner"). Returns the role, or
// null after sending a 403.
async function memberListFor(userId) {
  try {
    const docs = await readCollection("members");
    const doc = docs[userId];
    return Array.isArray(doc?.members) ? doc.members : [];
  } catch {
    return [];
  }
}

async function requireRole(req, res, auth, action) {
  const members = await memberListFor(auth.user.id);
  try {
    // The signed-in user owns this account (single-user account model:
    // the members list holds invited teammates, who have no separate
    // login yet). An explicit owner role wins in roleOf, so the owner is
    // never locked out of their own account by inviting a member — the
    // previous code returned null for the owner once the members list was
    // non-empty, which made every RBAC-guarded route (reports, audit CSV,
    // billing CSV) 403 for the owner.
    return assertRole({ ...auth.user, role: "owner" }, members, action);
  } catch (e) {
    err(res, e.status || 403, e.message);
    return null;
  }
}

// Mint a server session (30 days) and persist it. In Firebase mode the
// Firebase tokens ride in the session record so later requests can act on
// the user's behalf in Firestore.
async function createSession(userId, fbAuth) {
  const token = newSessionToken();
  const sessions = await readCollection("sessions");
  sessions[hashToken(token)] = {
    userId,
    createdAt: new Date().toISOString(),
    expiresAt: sessionExpiry(),
    ...(fbAuth ? {
      fbIdToken: fbAuth.idToken,
      fbRefreshToken: fbAuth.refreshToken,
      fbTokenExpiry: Math.floor(Date.now() / 1000) + (fbAuth.expiresIn || 3600),
    } : {}),
  };
  await writeCollection("sessions", sessions);
  return token;
}

function publicUser(user) {
  return {
    id: user.id, name: user.name, email: user.email, defaultRegion: user.defaultRegion,
    timezone: user.timezone || "UTC", createdAt: user.createdAt,
    ...(user.emailVerified !== undefined ? { emailVerified: user.emailVerified } : {}),
  };
}

function addHistory(workload, action, detail) {
  workload.history = workload.history || [];
  workload.history.push({ at: new Date().toISOString(), action, detail });
  return workload;
}

// First sign-in seeds the six real-world example workflows (labelled
// "Example" in the UI; not the user's own jobs; deletable).
async function seedIfNeeded(userId) {
  const workloads = await readCollection("workloads");
  const mine = Object.values(workloads).filter((w) => w.userId === userId);
  const users = await readCollection("users");
  const user = users[userId];
  if (mine.length === 0 && user && !user.seeded) {
    const examples = exampleWorkflows();
    for (const s of examples) {
      s.userId = userId;
      workloads[s.id] = addHistory(s, "created", "Example workflow added on first sign-in");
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

// Audit log: every scheduling decision (and budget/org change) is recorded
// with who, what and when, so a company can review exactly what CarbonShift
// did on its behalf. Entries are per-account and deleted with the account.
async function addAudit(req, user, action, workloadId, workloadName, detail) {
  const audit = await readCollection("audit");
  const entry = {
    id: newId("au"),
    userId: user.id,
    userEmail: user.email,
    action,
    workloadId: workloadId || null,
    workloadName: workloadName || null,
    detail,
    ip: clientIp(req),
    at: new Date().toISOString(),
  };
  audit[entry.id] = entry;
  const ids = Object.keys(audit);
  if (ids.length > 1000) {
    // Keep the newest 1000 entries.
    const sorted = ids.sort((a, b) => new Date(audit[a].at) - new Date(b.at));
    for (const old of sorted.slice(0, ids.length - 1000)) delete audit[old];
  }
  await writeCollection("audit", audit);
  return entry;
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
  // Harness pattern: alerts fire at 50/75/90/100% of each budget.
  const level = (pct) => (pct >= 100 ? 100 : pct >= 90 ? 90 : pct >= 75 ? 75 : pct >= 50 ? 50 : 0);
  const moneyLevel = level(moneyPct);
  const carbonLevel = level(carbonPct);
  if (moneyLevel > (budget.moneyAlertLevel || 0)) {
    created.push(await createAlert(userId, moneyLevel >= 100 ? "budget-exceeded" : "budget-warning",
      moneyLevel >= 100 ? "Money budget exceeded" : `Money budget ${moneyLevel}% used`,
      `You have used $${usage.moneyUsed.toFixed(2)} of your $${budget.moneyBudgetUsd.toFixed(2)} monthly money budget (${Math.round(moneyPct)}%).`));
  }
  if (carbonLevel > (budget.carbonAlertLevel || 0)) {
    created.push(await createAlert(userId, carbonLevel >= 100 ? "budget-exceeded" : "budget-warning",
      carbonLevel >= 100 ? "Carbon budget exceeded" : `Carbon budget ${carbonLevel}% used`,
      `You have used ${usage.carbonKgUsed.toFixed(2)} kg of your ${budget.carbonBudgetKg.toFixed(2)} kg monthly carbon budget (${Math.round(carbonPct)}%).`));
  }
  // Forecast breach: at the current daily rate the budget will be exceeded
  // by month-end. Alert once per month per budget (tracked on the doc).
  const now = new Date();
  const monthKey = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}`;
  const daysInMonth = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 0)).getUTCDate();
  const breach = forecastBreach(usage, budget, now.getUTCDate(), daysInMonth);
  let changed = moneyLevel !== (budget.moneyAlertLevel || 0) || carbonLevel !== (budget.carbonAlertLevel || 0);
  if (breach.breached && budget.forecastAlertMonth !== monthKey) {
    created.push(await createAlert(userId, "forecast-breach", "Forecast: budget breach expected",
      breach.message));
    budget.forecastAlertMonth = monthKey;
    changed = true;
  } else if (!breach.breached && budget.forecastAlertMonth) {
    budget.forecastAlertMonth = null;
    changed = true;
  }
  if (changed) {
    budget.moneyAlertLevel = moneyLevel;
    budget.carbonAlertLevel = carbonLevel;
    budgets[userId] = budget;
    await writeCollection("budgets", budgets);
  }
  return created;
}

// --- API handlers ----------------------------------------------------------
async function apiAuthSignup(req, res) {
  if (rateLimitExceeded(`signup:${clientIp(req)}`, 20, 60 * 60_000)) {
    res.writeHead(429, { "Content-Type": "application/json", "Retry-After": "3600" });
    res.end(JSON.stringify({ error: "Too many accounts created from this address. Try again later." }));
    return;
  }
  const body = await readBody(req);
  const name = (body.name || "").trim();
  const email = (body.email || "").trim().toLowerCase();
  const password = body.password || "";
  const defaultRegion = body.defaultRegion || "ap-southeast-1";
  const timezone = TIMEZONES.includes(body.timezone) ? body.timezone : "UTC";
  if (!name) return err(res, 400, "Name is required");
  if (name.length > 120) return err(res, 400, "Name must be 120 characters or fewer");
  if (!isValidEmail(email)) return err(res, 400, "Enter a valid email address");
  const pwError = validatePassword(password);
  if (pwError) return err(res, 400, pwError);
  if (!REGIONS[defaultRegion]) return err(res, 400, "Invalid default region");
  if (firebaseEnabled()) {
    // Firebase Auth owns the credential. Duplicate emails are rejected by
    // Firebase itself (EMAIL_EXISTS -> human message in firebase.mjs).
    let fbAuth;
    try {
      fbAuth = await fbSignUp(email, password);
    } catch (e) {
      return err(res, e.status || 400, e.message);
    }
    enterFirebaseContext({ uid: fbAuth.uid, idToken: fbAuth.idToken });
    const user = {
      id: fbAuth.uid, name, email, defaultRegion, timezone,
      createdAt: new Date().toISOString(), seeded: false, emailVerified: false,
    };
    // The Firebase account already exists from here on. If the profile
    // write or the session fails, say so truthfully — the user can log in
    // (login rebuilds a missing profile) — instead of a bare "Server error"
    // that hides a created account.
    try {
      await writeCollection("users", { [user.id]: user });
      // Verification email is best-effort here; the user can resend it from
      // Settings. A failure to send must not fail the signup.
      try { await fbSendVerification(fbAuth.idToken); } catch { /* resend available */ }
      const token = await createSession(user.id, fbAuth);
      await seedIfNeeded(user.id);
      res.writeHead(201, { "Content-Type": "application/json", "Set-Cookie": sessionCookie(token) });
      res.end(JSON.stringify({ user: publicUser(user) }));
    } catch {
      return err(res, 500, "Your account was created, but we couldn't start your session. Please log in.");
    }
    return;
  }
  const users = await readCollection("users");
  if (Object.values(users).some((u) => u.email === email)) return err(res, 400, "An account with this email already exists");
  const user = {
    id: newId("u"), name, email, passwordHash: hashPassword(password),
    defaultRegion, timezone, createdAt: new Date().toISOString(), seeded: false,
  };
  users[user.id] = user;
  try {
    await writeCollection("users", users);
    const token = await createSession(user.id, null);
    await seedIfNeeded(user.id);
    res.writeHead(201, { "Content-Type": "application/json", "Set-Cookie": sessionCookie(token) });
    res.end(JSON.stringify({ user: publicUser(user) }));
  } catch {
    return err(res, 500, "Your account was created, but we couldn't start your session. Please log in.");
  }
}

async function apiAuthLogin(req, res) {
  // Keyed by IP + account: one account's failed attempts must not lock out
  // every other user behind the same shared IP (office / NAT). Brute force
  // against a single account is still capped at 10 failures per 15 minutes.
  const body = await readBody(req);
  const email = (body.email || "").trim().toLowerCase();
  const password = body.password || "";
  const loginKey = `login:${clientIp(req)}:${email}`;
  if (rateLimitExceeded(loginKey, 10, 15 * 60_000)) {
    res.writeHead(429, { "Content-Type": "application/json", "Retry-After": "900" });
    res.end(JSON.stringify({ error: "Too many failed login attempts. Try again in 15 minutes." }));
    return;
  }
  if (firebaseEnabled()) {
    let fbAuth;
    try {
      fbAuth = await fbSignIn(email, password);
    } catch (e) {
      return err(res, e.status || 401, e.message);
    }
    rateLimitReset(loginKey);
    enterFirebaseContext({ uid: fbAuth.uid, idToken: fbAuth.idToken });
    let info = null;
    try { info = await fbLookup(fbAuth.idToken); } catch { /* verified flag stays as stored */ }
    // The password already checked out with Firebase from here on. If the
    // profile write or the session fails, say so truthfully instead of a
    // bare "Server error" — the user is authenticated and can simply retry.
    try {
      const users = await readCollection("users");
      let user = users[fbAuth.uid];
      if (!user) {
        // Account exists in Firebase but has no profile yet (e.g. created
        // before this backend): build a minimal profile from the Firebase record.
        user = {
          id: fbAuth.uid, name: email.split("@")[0], email,
          defaultRegion: "ap-southeast-1", timezone: "UTC", createdAt: new Date().toISOString(),
          seeded: false, emailVerified: Boolean(info?.emailVerified),
        };
      } else if (info) {
        user = { ...user, emailVerified: Boolean(info.emailVerified) };
      }
      await writeCollection("users", { [user.id]: user });
      const token = await createSession(user.id, fbAuth);
      await seedIfNeeded(user.id);
      res.writeHead(200, { "Content-Type": "application/json", "Set-Cookie": sessionCookie(token) });
      res.end(JSON.stringify({ user: publicUser(user) }));
    } catch {
      return err(res, 500, "Login succeeded, but we couldn't save your session. Please try again.");
    }
    return;
  }
  const users = await readCollection("users");
  const user = Object.values(users).find((u) => u.email === email);
  if (!user || !verifyPassword(password, user.passwordHash)) {
    return err(res, 401, "Incorrect email or password");
  }
  rateLimitReset(loginKey);
  try {
    const token = await createSession(user.id, null);
    await seedIfNeeded(user.id);
    res.writeHead(200, { "Content-Type": "application/json", "Set-Cookie": sessionCookie(token) });
    res.end(JSON.stringify({ user: publicUser(user) }));
  } catch {
    return err(res, 500, "Login succeeded, but we couldn't save your session. Please try again.");
  }
}

// Request a password-reset email. Public, Firebase mode only: Firebase
// sends the reset link (its hosted reset page) via sendOobCode
// PASSWORD_RESET. The response is always the same generic success whether
// or not the email has an account, so the endpoint cannot be used to
// enumerate accounts. In fallback mode there is no email sender, so the
// API says so plainly instead of pretending an email was sent.
async function apiAuthForgotPassword(req, res) {
  if (rateLimitExceeded(`forgot:${clientIp(req)}`, 5, 60 * 60_000)) {
    res.writeHead(429, { "Content-Type": "application/json", "Retry-After": "3600" });
    res.end(JSON.stringify({ error: "Too many reset requests from this address. Try again later." }));
    return;
  }
  const body = await readBody(req);
  const email = (body.email || "").trim().toLowerCase();
  if (!isValidEmail(email)) return err(res, 400, "Enter a valid email address");
  if (!firebaseEnabled()) {
    return err(res, 400, "Password reset by email is not available in this deployment. Contact support to regain access to your account.");
  }
  try {
    await fbSendPasswordReset(email);
  } catch (e) {
    return err(res, e.status || 400, e.message);
  }
  sendJson(res, 200, { ok: true });
}

async function apiAuthLogout(req, res) {
  const token = parseCookies(req).cs_session;
  if (token) {
    const sessions = await readCollection("sessions");
    if (sessions[hashToken(token)]) {
      delete sessions[hashToken(token)];
      await writeCollection("sessions", sessions);
    }
  }
  res.writeHead(200, { "Content-Type": "application/json", "Set-Cookie": clearSessionCookie() });
  res.end(JSON.stringify({ ok: true }));
}

// Resend the Firebase email-verification message. Firebase mode only.
async function apiAuthResendVerification(req, res) {
  const auth = await requireAuth(req, res);
  if (!auth) return;
  if (!firebaseEnabled() || !auth.fb) return err(res, 400, "Email verification is available with Firebase auth only");
  try {
    await fbSendVerification(auth.fb.idToken);
    sendJson(res, 200, { ok: true });
  } catch (e) {
    err(res, e.status || 400, e.message);
  }
}

async function apiAuthChangePassword(req, res) {
  const auth = await requireAuth(req, res);
  if (!auth) return;
  const { user } = auth;
  const body = await readBody(req);
  const pwError = validatePassword(body.newPassword || "");
  if (pwError) return err(res, 400, pwError);
  if (firebaseEnabled()) {
    // Confirm the current password with Firebase, then change it there.
    // The change returns fresh tokens, which replace the ones in this session.
    try {
      await fbSignIn(user.email, body.currentPassword || "");
      const changed = await fbChangePassword(auth.fb.idToken, body.newPassword);
      const sessions = await readCollection("sessions");
      const session = sessions[hashToken(auth.sessionToken)];
      if (session) {
        session.fbIdToken = changed.idToken;
        session.fbRefreshToken = changed.refreshToken;
        session.fbTokenExpiry = Math.floor(Date.now() / 1000) + changed.expiresIn;
        sessions[hashToken(auth.sessionToken)] = session;
        await writeCollection("sessions", sessions);
      }
    } catch (e) {
      return err(res, e.status || 400, e.message);
    }
    sendJson(res, 200, { ok: true });
    return;
  }
  if (!verifyPassword(body.currentPassword || "", user.passwordHash)) return err(res, 400, "Current password is incorrect");
  const users = await readCollection("users");
  const stored = users[user.id];
  stored.passwordHash = hashPassword(body.newPassword);
  await writeCollection("users", users);
  sendJson(res, 200, { ok: true });
}

async function apiAuthDeleteAccount(req, res) {
  const auth = await requireAuth(req, res);
  if (!auth) return;
  const { user } = auth;
  const body = await readBody(req);
  if (firebaseEnabled()) {
    // Confirm the password with Firebase, then delete the Firebase account
    // and every Firestore document the user owns.
    try {
      const confirmed = await fbSignIn(user.email, body.password || "");
      await fbDeleteAccount(confirmed.idToken);
    } catch (e) {
      return err(res, e.status || 400, e.message);
    }
    await firebaseDeleteUserData(auth.fb);
  } else {
    const users = await readCollection("users");
    const stored = users[user.id];
    if (!stored || !verifyPassword(body.password || "", stored.passwordHash)) return err(res, 400, "Password is incorrect");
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
    const orgs = await readCollection("org");
    delete orgs[user.id];
    await writeCollection("org", orgs);
    const audit = await readCollection("audit");
    for (const [id, a] of Object.entries(audit)) if (a.userId === user.id) delete audit[id];
    await writeCollection("audit", audit);
  }
  const sessions = await readCollection("sessions");
  for (const [hash, sess] of Object.entries(sessions)) if (sess.userId === user.id) delete sessions[hash];
  await writeCollection("sessions", sessions);
  res.writeHead(200, { "Content-Type": "application/json", "Set-Cookie": clearSessionCookie() });
  res.end(JSON.stringify({ ok: true }));
}

async function apiAuthMe(req, res, auth) {
  sendJson(res, 200, { user: publicUser(auth.user) });
}

async function apiProfileUpdate(req, res, auth) {
  const { user } = auth;
  const body = await readBody(req);
  const name = (body.name || "").trim();
  if (!name) return err(res, 400, "Name is required");
  if (body.defaultRegion && !REGIONS[body.defaultRegion]) return err(res, 400, "Invalid default region");
  user.name = name;
  if (body.defaultRegion) user.defaultRegion = body.defaultRegion;
  if (body.timezone && TIMEZONES.includes(body.timezone)) user.timezone = body.timezone;
  await writeCollection("users", { [user.id]: user });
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
    instanceType: body.instanceType || "t3.medium",
    regionPreference: body.regionPreference || "any",
    // Allocation (M4): team / project / tags, and the scheduler flexibility
    // flag (M6: "strict" pins the region preference, "flexible" allows
    // substitution). allocationFields trims and dedupes; see src/billing.mjs.
    ...allocationFields(body),
    flexibility: body.flexibility === "strict" ? "strict" : "flexible",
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
  let vcpus = null;
  try {
    const table = loadPriceTable();
    vcpus = (table.instanceTypes?.[input.instanceType]?.vcpus || 2) * input.computeUnits;
  } catch { /* price table missing: vcpus stays null, scheduling will report it */ }
  const workload = {
    id: newId("wl"), userId: auth.user.id, ...input, vcpus, notes: (body.notes || "").trim() || null,
    status: "queued", example: false,
    createdAt: now, scheduledWindow: null, greenScore: null, costScore: null, carbonScore: null,
    costNow: null, costScheduled: null, co2NowG: null, co2ScheduledG: null,
    moneySaved: null, co2AvoidedG: null, history: [],
  };
  addHistory(workload, "created", `Workload created (${workload.class}, ${workload.durationHours}h)`);
  const workloads = await readCollection("workloads");
  workloads[workload.id] = workload;
  await writeCollection("workloads", workloads);
  await addAudit(req, auth.user, "created", workload.id, workload.name,
    `Workload created (${workload.class}, ${workload.durationHours}h, ${workload.instanceType} x${workload.computeUnits})`);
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
  const name = found.workload.name;
  delete found.workloads[id];
  await writeCollection("workloads", found.workloads);
  await addAudit(req, auth.user, "deleted", id, name, `Workload "${name}" deleted`);
  sendJson(res, 200, { ok: true });
}

async function apiWorkloadSchedule(req, res, auth, id) {
  const found = await getOwnWorkload(req, res, auth, id);
  if (!found) return;
  const { workloads, workload } = found;
  // Dry-run (M6): return the plan without persisting anything and without
  // the email-verification gate — planning is read-only, like viewing
  // candidate windows. A dry-run never creates an audit entry or an alert.
  let body = {};
  try { body = await readBody(req); } catch { body = {}; }
  if (body.dryRun === true) {
    try {
      const intensities = await currentIntensities();
      const overrides = overridesFromIntensities(intensities);
      const result = dryRunSchedule(workload, { now: new Date(), overrides, defaultRegion: auth.user.defaultRegion || "ap-southeast-1" });
      return sendJson(res, 200, { dryRun: true, workload, result });
    } catch (e) {
      return err(res, 400, e.message);
    }
  }
  // Email verification gate (Firebase mode): scheduling is a real action on
  // a real account, so the email must be verified first. Viewing windows and
  // managing workloads is still allowed unverified.
  if (firebaseEnabled() && auth.user.emailVerified === false) {
    return err(res, 403, "Please verify your email address before scheduling. Use the verification link sent to your inbox, or resend it from Settings.");
  }
  const wasScheduled = workload.status === "scheduled" && workload.scheduledWindow;
  let result;
  try {
    const intensities = await currentIntensities();
    const overrides = overridesFromIntensities(intensities);
    result = scheduleWorkload(workload, { now: new Date(), overrides, defaultRegion: auth.user.defaultRegion || "ap-southeast-1" });
    workload.carbonSource = intensities.values[result.region]?.source || "unavailable";
    workload.carbonLiveAvailable = intensities.liveAvailable;
  } catch (e) {
    return err(res, 400, e.message);
  }
  workload.baselineRegion = result.baselineRegion;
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
    `${wasScheduled ? "Re-scheduled" : "Scheduled"} in ${REGIONS[result.region].label} from ${fmtUTC(result.startISO)} to ${fmtUTC(result.endISO)} · Green Score ${result.greenScore} · saved $${result.moneySaved.toFixed(2)} and ${result.co2AvoidedG} g CO₂ vs running now`);
  workloads[id] = workload;
  await writeCollection("workloads", workloads);
  await addAudit(req, auth.user, wasScheduled ? "rescheduled" : "scheduled", id, workload.name,
    `${wasScheduled ? "Re-scheduled" : "Scheduled"} in ${REGIONS[result.region].label} from ${fmtUTC(result.startISO)} to ${fmtUTC(result.endISO)} · Green Score ${result.greenScore} · saved $${result.moneySaved.toFixed(2)} and ${result.co2AvoidedG} g CO₂ vs running now in ${REGIONS[result.baselineRegion].label}`);
  if (wasScheduled) {
    await createAlert(auth.user.id, "rescheduled", "Workload rescheduled",
      `"${workload.name}" was rescheduled to ${REGIONS[result.region].label} starting ${fmtUTC(result.startISO)} (Green Score ${result.greenScore}).`);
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
  await addAudit(req, auth.user, "completed", id, workload.name, `Workload "${workload.name}" marked completed`);
  await checkBudgetAlerts(auth.user.id);
  // Actual vs forecast (M5): verify the run against real grid history where
  // one exists (UK/NESO). Best-effort — if history is unavailable the
  // completion still stands and the reason is recorded on the workload.
  let finalWorkload = workload;
  try {
    finalWorkload = await recordActual(auth.user.id, id);
  } catch {
    finalWorkload = (await readCollection("workloads"))[id] || workload;
  }
  sendJson(res, 200, { workload: finalWorkload });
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
    const windows = candidateWindows(workload, { now: new Date(), overrides, defaultRegion: auth.user.defaultRegion || "ap-southeast-1" });
    sendJson(res, 200, {
      workloadId,
      windows: windows.slice(0, 60),
      totalWindows: windows.length,
      unavailableRegions: windows.unavailableRegions || [],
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
  // Forecast + per-team usage (M7) ride on the same response so the
  // Budgets & Alerts page can show them without a second round-trip.
  const fc = await budgetsWithForecast(auth.user.id);
  sendJson(res, 200, {
    budgets: { moneyBudgetUsd: budget.moneyBudgetUsd, carbonBudgetKg: budget.carbonBudgetKg, teams: budget.teams || {} },
    usage,
    moneyPct: budget.moneyBudgetUsd > 0 ? round2((usage.moneyUsed / budget.moneyBudgetUsd) * 100) : 0,
    carbonPct: budget.carbonBudgetKg > 0 ? round2((usage.carbonKgUsed / budget.carbonBudgetKg) * 100) : 0,
    forecast: {
      projectedMoney: fc.forecast.projectedMoney,
      projectedCarbon: fc.forecast.projectedCarbon,
      dailyRateMoney: fc.forecast.dailyRateMoney,
      dailyRateCarbon: fc.forecast.dailyRateCarbon,
      breach: fc.breach.breached,
      message: fc.breach.message,
      method: fc.forecast.method,
    },
    teamsUsage: fc.teams.map((t) => ({
      team: t.team, moneyUsed: t.moneyUsed, carbonKgUsed: t.carbonKgUsed,
      moneyPct: t.moneyPct, carbonPct: t.carbonPct,
      moneyBudgetUsd: t.moneyBudgetUsd, carbonBudgetKg: t.carbonBudgetKg,
    })),
  });
}

async function apiBudgetsPut(req, res, auth) {
  const body = await readBody(req);
  const moneyBudgetUsd = Number(body.moneyBudgetUsd);
  const carbonBudgetKg = Number(body.carbonBudgetKg);
  if (!Number.isFinite(moneyBudgetUsd) || moneyBudgetUsd < 0) return err(res, 400, "Money budget must be 0 or more");
  if (!Number.isFinite(carbonBudgetKg) || carbonBudgetKg < 0) return err(res, 400, "Carbon budget must be 0 or more");
  // Per-team budgets (M7): { teamName: { moneyBudgetUsd, carbonBudgetKg } }.
  // Omitted entirely means "keep the stored teams"; an empty object clears them.
  let teams = undefined;
  if (body.teams !== undefined && body.teams !== null) {
    if (typeof body.teams !== "object" || Array.isArray(body.teams)) return err(res, 400, "Teams must be an object keyed by team name");
    teams = {};
    for (const [name, tb] of Object.entries(body.teams)) {
      const clean = String(name || "").trim();
      if (!clean || clean.length > 80) return err(res, 400, "Team names must be 1-80 characters");
      const m = Number(tb?.moneyBudgetUsd);
      const c = Number(tb?.carbonBudgetKg);
      if (!Number.isFinite(m) || m < 0) return err(res, 400, `Money budget for team "${clean}" must be 0 or more`);
      if (!Number.isFinite(c) || c < 0) return err(res, 400, `Carbon budget for team "${clean}" must be 0 or more`);
      teams[clean] = { moneyBudgetUsd: m, carbonBudgetKg: c };
    }
  }
  const budgets = await readCollection("budgets");
  const prev = budgets[auth.user.id] || defaultBudgets();
  budgets[auth.user.id] = {
    moneyBudgetUsd, carbonBudgetKg,
    teams: teams !== undefined ? teams : (prev.teams || {}),
    moneyAlertLevel: prev.moneyAlertLevel || 0, carbonAlertLevel: prev.carbonAlertLevel || 0,
    forecastAlertMonth: prev.forecastAlertMonth || null,
    updatedAt: new Date().toISOString(),
  };
  await writeCollection("budgets", budgets);
  await addAudit(req, auth.user, "budgets-updated", null, null,
    `Monthly budgets set to $${moneyBudgetUsd} and ${carbonBudgetKg} kg CO₂${teams !== undefined ? ` (${Object.keys(teams).length} team budget${Object.keys(teams).length === 1 ? "" : "s"})` : ""}`);
  await checkBudgetAlerts(auth.user.id);
  sendJson(res, 200, { budgets: { moneyBudgetUsd, carbonBudgetKg, teams: budgets[auth.user.id].teams } });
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
  const [workloads, budgets, orgs] = await Promise.all([readCollection("workloads"), readCollection("budgets"), readCollection("org")]);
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
    emailVerified: auth.user.emailVerified ?? null,
    firebase: firebaseEnabled(),
    totals: { moneySaved, co2AvoidedG: co2Avoided, scheduledCount: scheduled.length, workloadCount: mine.length, avgGreenScore },
    workloads: mine.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt)),
    daily: Object.values(days),
    budgets: { moneyBudgetUsd: budget.moneyBudgetUsd, carbonBudgetKg: budget.carbonBudgetKg, usage },
    org: { companyName: orgs[auth.user.id]?.companyName || "", department: orgs[auth.user.id]?.department || "" },
    carbon: {
      values: Object.fromEntries(Object.entries(intensities.values).map(([r, v]) => [r, { intensity: v.intensity, source: v.source }])),
      liveAvailable: intensities.liveAvailable,
      liveErrors: intensities.liveErrors,
    },
  });
}

async function apiHealth(req, res) {
  let londonSource = "unavailable";
  try {
    const intensities = await currentIntensities();
    londonSource = intensities.values["eu-west-2"]?.source || "unavailable";
  } catch { /* health stays up; london stays unavailable */ }
  sendJson(res, 200, { ok: true, version: VERSION, storage: storageKind(), backend: firebaseEnabled() ? "firestore" : storageKind(), firebase: firebaseEnabled(), carbon: { london: londonSource } });
}

async function apiOrgGet(req, res, auth) {
  const orgs = await readCollection("org");
  const org = orgs[auth.user.id] || { companyName: "", department: "" };
  sendJson(res, 200, { org: { companyName: org.companyName || "", department: org.department || "" } });
}

async function apiOrgPut(req, res, auth) {
  const body = await readBody(req);
  const companyName = (body.companyName || "").trim();
  const department = (body.department || "").trim();
  if (companyName.length > 120) return err(res, 400, "Company name must be 120 characters or fewer");
  if (department.length > 120) return err(res, 400, "Department must be 120 characters or fewer");
  const orgs = await readCollection("org");
  orgs[auth.user.id] = { companyName, department, updatedAt: new Date().toISOString() };
  await writeCollection("org", orgs);
  await addAudit(req, auth.user, "org-updated", null, null,
    `Organisation settings updated${companyName ? ` — ${companyName}` : ""}`);
  sendJson(res, 200, { org: { companyName, department } });
}

async function apiAuditList(req, res, auth) {
  const audit = await readCollection("audit");
  const mine = Object.values(audit)
    .filter((a) => a.userId === auth.user.id)
    .sort((a, b) => new Date(b.at) - new Date(a.at))
    .slice(0, 200);
  sendJson(res, 200, { audit: mine });
}

// --- Enterprise routes (M1–M11) -------------------------------------------
// Each handler delegates to the feature module and maps its errors to an
// HTTP status (modules throw Error with .status where the status is known).

function handlerError(res, e, fallbackStatus = 400) {
  err(res, e.status || fallbackStatus, e.message || "Request failed");
}

async function apiBillingUploadRoute(req, res, auth) {
  if (!(await requireRole(req, res, auth, "manage-connections"))) return;
  const body = await readBody(req);
  try {
    const result = await uploadBilling(
      { filename: body.filename, csv: body.csv, invoiceTotalUsd: body.invoiceTotalUsd },
      auth.user.id
    );
    sendJson(res, 200, result);
  } catch (e) { handlerError(res, e); }
}

async function apiBillingSummaryRoute(req, res, auth, url) {
  try {
    sendJson(res, 200, await billingSummary(auth.user.id, url.searchParams.get("period") || undefined));
  } catch (e) { handlerError(res, e); }
}

async function apiBillingLinesRoute(req, res, auth, url) {
  const q = url.searchParams;
  try {
    sendJson(res, 200, await billingLines(auth.user.id, {
      period: q.get("period") || undefined,
      team: q.get("team") || undefined,
      region: q.get("region") || undefined,
      service: q.get("service") || undefined,
      limit: q.get("limit") || undefined,
      offset: q.get("offset") || undefined,
    }));
  } catch (e) { handlerError(res, e); }
}

async function apiBillingExportRoute(req, res, auth, url) {
  const q = url.searchParams;
  try {
    const csv = await billingExportCsv(auth.user.id, {
      period: q.get("period") || undefined,
      team: q.get("team") || undefined,
      region: q.get("region") || undefined,
      service: q.get("service") || undefined,
    });
    const date = new Date().toISOString().slice(0, 10);
    res.writeHead(200, {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="carbonshift-billing-${date}.csv"`,
      "Content-Length": Buffer.byteLength(csv),
    });
    res.end(csv);
  } catch (e) { handlerError(res, e); }
}

async function apiAllocationRoute(req, res, auth) {
  try {
    sendJson(res, 200, await allocationSummary(auth.user.id));
  } catch (e) { handlerError(res, e); }
}

async function apiBudgetsForecastRoute(req, res, auth) {
  try {
    sendJson(res, 200, await budgetsWithForecast(auth.user.id));
  } catch (e) { handlerError(res, e); }
}

async function apiReconciliationRoute(req, res, auth, url) {
  try {
    sendJson(res, 200, await reconciliation(auth.user.id, url.searchParams.get("period") || undefined));
  } catch (e) { handlerError(res, e); }
}

async function apiRecommendationsRoute(req, res, auth) {
  try {
    const recommendations = await listRecommendations(auth.user.id);
    sendJson(res, 200, { recommendations });
  } catch (e) { handlerError(res, e); }
}

async function apiRecommendationActionRoute(req, res, auth, workloadId, action) {
  if (!(await requireRole(req, res, auth, "schedule"))) return;
  const body = await readBody(req).catch(() => ({}));
  try {
    const workload = await recommendationActionHandler(auth.user.id, workloadId, action, { until: body.until });
    await addAudit(req, auth.user, `recommendation-${action}`, workloadId, workload.name,
      `Recommendation ${action} for "${workload.name}"${action === "accept" ? ` — scheduled in ${REGIONS[workload.scheduledWindow?.region]?.label || workload.scheduledWindow?.region || ""}` : ""}`);
    sendJson(res, 200, { workload });
  } catch (e) {
    handlerError(res, e, /not found/i.test(e.message || "") ? 404 : 400);
  }
}

async function apiBacktestRoute(req, res, auth, url) {
  const q = url.searchParams;
  const nights = Math.min(Math.max(Number(q.get("nights")) || 7, 1), 30);
  try {
    const result = await runBacktest({
      nights,
      region: q.get("region") || "eu-west-2",
      durationHours: Number(q.get("durationHours")) || 3,
      instanceType: q.get("instanceType") || "t3.medium",
      computeUnits: Number(q.get("computeUnits")) || 1,
    });
    sendJson(res, 200, result);
  } catch (e) { handlerError(res, e); }
}

// Build the anomaly-detection input from stored data only: trailing-30-day
// daily cost from billing lines (falling back to scheduled-workload costs
// before any CUR upload), per-dimension latest-day cost + trailing median,
// and scheduled-window intensities vs the day's forecast-curve p75. Empty
// input yields no anomalies — nothing is synthesised.
async function buildAnomalyInput(userId) {
  const [billing, workloads] = await Promise.all([readCollection("billing"), readCollection("workloads")]);
  const lines = Object.values(billing || {}).filter((l) => l.userId === userId);
  const mine = Object.values(workloads || {}).filter((w) => w.userId === userId);
  const now = new Date();
  const days = [];
  for (let i = 29; i >= 0; i--) {
    const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - i));
    days.push(d.toISOString().slice(0, 10));
  }
  const dailyMap = Object.fromEntries(days.map((d) => [d, 0]));
  const perDimDay = { byService: {}, byTeam: {} };
  const addDim = (group, key, day, cost) => {
    const map = perDimDay[group];
    map[key] = map[key] || {};
    map[key][day] = (map[key][day] || 0) + cost;
  };
  for (const l of lines) {
    const day = (l.date || "").slice(0, 10);
    if (!Object.prototype.hasOwnProperty.call(dailyMap, day)) continue;
    const cost = l.billedCost || 0;
    dailyMap[day] += cost;
    addDim("byService", l.service || "Unknown", day, cost);
    addDim("byTeam", l.team || "Unassigned", day, cost);
  }
  for (const w of mine) {
    if (!["scheduled", "completed"].includes(w.status) || !w.scheduledWindow || !w.costScheduled) continue;
    const day = w.scheduledWindow.startISO.slice(0, 10);
    if (!Object.prototype.hasOwnProperty.call(dailyMap, day)) continue;
    dailyMap[day] += w.costScheduled;
    addDim("byTeam", w.team || "Unassigned", day, w.costScheduled);
  }
  const dailyCost = days.map((d) => ({ date: d, cost: round2(dailyMap[d]) }));
  const latestDay = days[days.length - 1];
  const medianOf = (vals) => {
    const xs = [...vals].filter((v) => v > 0).sort((a, b) => a - b);
    if (!xs.length) return 0;
    const m = Math.floor(xs.length / 2);
    return xs.length % 2 ? xs[m] : (xs[m - 1] + xs[m]) / 2;
  };
  const dimensions = {};
  for (const [group, map] of Object.entries(perDimDay)) {
    dimensions[group] = Object.entries(map).map(([key, byDay]) => ({
      key,
      cost: round2(byDay[latestDay] || 0),
      median: round2(medianOf(days.map((d) => byDay[d] || 0))),
    }));
  }
  const windowChecks = [];
  try {
    const intensities = await currentIntensities();
    const overrides = overridesFromIntensities(intensities);
    for (const w of mine) {
      if (!["scheduled", "completed"].includes(w.status) || !w.scheduledWindow) continue;
      const ov = overrides[w.scheduledWindow.region];
      if (!ov?.curve) continue;
      const start = new Date(w.scheduledWindow.startISO);
      const dayStart = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth(), start.getUTCDate()));
      const curveVals = [];
      for (let h = 0; h < 24; h++) {
        const key = new Date(dayStart.getTime() + h * 3600_000).toISOString();
        if (typeof ov.curve[key] === "number") curveVals.push(ov.curve[key]);
      }
      if (curveVals.length < 4) continue;
      const sorted = [...curveVals].sort((a, b) => a - b);
      const p75 = sorted[Math.floor(0.75 * (sorted.length - 1))];
      const hour = new Date(start);
      hour.setUTCMinutes(0, 0, 0);
      const intensity = ov.curve[hour.toISOString()] ?? ov.current;
      if (typeof intensity !== "number") continue;
      windowChecks.push({ workloadId: w.id, workloadName: w.name, windowIntensity: intensity, dayP75: p75 });
    }
  } catch { /* no live data: window checks are skipped, not invented */ }
  return { dailyCost, dimensions, windowChecks };
}

async function apiAnomaliesListRoute(req, res, auth) {
  try {
    sendJson(res, 200, { anomalies: await listAnomalies(auth.user.id) });
  } catch (e) { handlerError(res, e); }
}

async function apiAnomaliesDetectRoute(req, res, auth) {
  try {
    const input = await buildAnomalyInput(auth.user.id);
    const result = await detectAndStore(auth.user.id, input);
    sendJson(res, 200, result);
  } catch (e) { handlerError(res, e); }
}

async function apiAnomalyActionRoute(req, res, auth, id, action) {
  // Triage acts on a finding: editors and above (the "schedule" permission
  // is the closest matrix action for acting on operational findings).
  if (!(await requireRole(req, res, auth, "schedule"))) return;
  try {
    sendJson(res, 200, { anomaly: await anomalyAction(auth.user.id, id, action) });
  } catch (e) { handlerError(res, e); }
}

async function apiConnectionsRoute(req, res, auth) {
  try {
    sendJson(res, 200, await getConnections(auth.user.id));
  } catch (e) { handlerError(res, e); }
}

async function apiConnectionsAwsRoute(req, res, auth) {
  if (!(await requireRole(req, res, auth, "manage-connections"))) return;
  const body = await readBody(req);
  try {
    const connection = await saveAwsConnection(auth.user.id, { roleArn: body.roleArn });
    await addAudit(req, auth.user, "connection-saved", null, null,
      `AWS connection recorded (RoleArn ${body.roleArn}) — pending verification`);
    sendJson(res, 200, { connection });
  } catch (e) { handlerError(res, e); }
}

async function apiMembersRoute(req, res, auth) {
  try {
    sendJson(res, 200, { members: await listMembers(auth.user.id) });
  } catch (e) { handlerError(res, e); }
}

async function apiMembersInviteRoute(req, res, auth) {
  if (!(await requireRole(req, res, auth, "manage-members"))) return;
  const body = await readBody(req);
  try {
    const member = await inviteMember(auth.user.id, { email: body.email, role: body.role });
    await addAudit(req, auth.user, "member-invited", null, null,
      `Invited ${member.email} as ${member.role}`);
    sendJson(res, 201, { member });
  } catch (e) { handlerError(res, e); }
}

async function apiMembersRoleRoute(req, res, auth, email) {
  if (!(await requireRole(req, res, auth, "manage-members"))) return;
  const body = await readBody(req);
  try {
    const member = await setMemberRole(auth.user.id, decodeURIComponent(email), body.role);
    await addAudit(req, auth.user, "member-role-changed", null, null,
      `Role for ${member.email} changed to ${member.role}`);
    sendJson(res, 200, { member });
  } catch (e) { handlerError(res, e); }
}

async function apiMembersRemoveRoute(req, res, auth, email) {
  if (!(await requireRole(req, res, auth, "manage-members"))) return;
  try {
    const result = await removeMember(auth.user.id, decodeURIComponent(email));
    await addAudit(req, auth.user, "member-removed", null, null,
      `Removed member ${result.removed}`);
    sendJson(res, 200, result);
  } catch (e) { handlerError(res, e); }
}

async function apiReportsListRoute(req, res, auth) {
  const reports = await readCollection("reports");
  const mine = Object.values(reports)
    .filter((r) => r.userId === auth.user.id)
    .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
  sendJson(res, 200, { reports: mine });
}

async function apiReportsCreateRoute(req, res, auth) {
  if (!(await requireRole(req, res, auth, "export"))) return;
  const body = await readBody(req);
  const period = body.period && /^\d{4}-\d{2}$/.test(body.period) ? body.period : new Date().toISOString().slice(0, 7);
  const workloads = await readCollection("workloads");
  const mine = Object.values(workloads).filter((w) => w.userId === auth.user.id);
  const inPeriod = mine.filter((w) => (w.scheduledWindow?.startISO || w.createdAt || "").slice(0, 7) === period);
  const scheduled = inPeriod.filter((w) => ["scheduled", "completed"].includes(w.status));
  const report = {
    id: newId("rep"), userId: auth.user.id,
    name: (body.name || "").trim() || `Monthly savings report — ${period}`,
    kind: "monthly-savings", period, createdAt: new Date().toISOString(), status: "ready",
    totals: {
      moneySaved: round2(scheduled.reduce((s, w) => s + (w.moneySaved || 0), 0)),
      co2AvoidedKg: round2(scheduled.reduce((s, w) => s + (w.co2AvoidedG || 0), 0) / 1000),
      scheduledCount: scheduled.length,
      workloadCount: inPeriod.length,
    },
    methodologyVersion: METHODOLOGY_VERSION,
  };
  const reports = await readCollection("reports");
  reports[report.id] = report;
  await writeCollection("reports", reports);
  await addAudit(req, auth.user, "report-created", null, null, `Report "${report.name}" created (${period})`);
  sendJson(res, 201, { report });
}

async function apiAuditExportRoute(req, res, auth) {
  if (!(await requireRole(req, res, auth, "view-audit"))) return;
  try {
    const csv = await auditExportCsv(auth.user.id);
    const date = new Date().toISOString().slice(0, 10);
    res.writeHead(200, {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="carbonshift-audit-${date}.csv"`,
      "Content-Length": Buffer.byteLength(csv),
    });
    res.end(csv);
  } catch (e) { handlerError(res, e); }
}

// Google sign-in (M10, public): exchange a Google ID token for a Firebase
// credential, then sign the user in exactly like the password flow. The
// client-side button still needs a Google Cloud OAuth client (client ID),
// which does not exist — this endpoint is ready, the button is not.
async function apiAuthGoogle(req, res) {
  if (rateLimitExceeded(`google:${clientIp(req)}`, 10, 15 * 60_000)) {
    res.writeHead(429, { "Content-Type": "application/json", "Retry-After": "900" });
    res.end(JSON.stringify({ error: "Too many Google sign-in attempts. Try again in 15 minutes." }));
    return;
  }
  const body = await readBody(req);
  if (!body.idToken) return err(res, 400, "Google ID token is required");
  if (!firebaseEnabled()) {
    return err(res, 503, "Google sign-in is not configured: FIREBASE_API_KEY is not set on the server.");
  }
  let fbAuth;
  try {
    fbAuth = await googleSignIn(body.idToken);
  } catch (e) {
    return err(res, e.status || 401, e.message);
  }
  rateLimitReset(`google:${clientIp(req)}`);
  enterFirebaseContext({ uid: fbAuth.uid, idToken: fbAuth.idToken });
  let info = null;
  try { info = await fbLookup(fbAuth.idToken); } catch { /* verified flag stays as stored */ }
  try {
    const users = await readCollection("users");
    let user = users[fbAuth.uid];
    const email = fbAuth.email || info?.email || "";
    if (!user) {
      user = {
        id: fbAuth.uid, name: email ? email.split("@")[0] : "Google user", email,
        defaultRegion: "ap-southeast-1", timezone: "UTC", createdAt: new Date().toISOString(),
        seeded: false, emailVerified: Boolean(fbAuth.emailVerified ?? info?.emailVerified),
      };
    } else if (info) {
      user = { ...user, emailVerified: Boolean(info.emailVerified) };
    }
    await writeCollection("users", { [user.id]: user });
    const token = await createSession(user.id, fbAuth);
    await seedIfNeeded(user.id);
    res.writeHead(200, { "Content-Type": "application/json", "Set-Cookie": sessionCookie(token) });
    res.end(JSON.stringify({ user: publicUser(user) }));
  } catch {
    return err(res, 500, "Google sign-in succeeded, but we couldn't save your session. Please try again.");
  }
}

function csvCell(v) {
  if (v === null || v === undefined) return "";
  const s = String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

async function apiExportCsv(req, res, auth) {
  const workloads = await readCollection("workloads");
  const mine = Object.values(workloads)
    .filter((w) => w.userId === auth.user.id)
    .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
  const header = ["workload", "type", "class", "instance_type", "compute_units", "region", "start", "end", "status", "green_score", "cost_now_usd", "cost_scheduled_usd", "money_saved_usd", "co2_now_g", "co2_scheduled_g", "co2_avoided_g", "baseline_region", "created"];
  const lines = [header.join(",")];
  for (const w of mine) {
    lines.push([
      w.name, w.type, w.class, w.instanceType || "", w.computeUnits,
      w.scheduledWindow?.region || "", w.scheduledWindow?.startISO || "", w.scheduledWindow?.endISO || "",
      w.status, w.greenScore ?? "", w.costNow ?? "", w.costScheduled ?? "", w.moneySaved ?? "",
      w.co2NowG ?? "", w.co2ScheduledG ?? "", w.co2AvoidedG ?? "", w.baselineRegion || "", w.createdAt,
    ].map(csvCell).join(","));
  }
  const body = lines.join("\n") + "\n";
  const date = new Date().toISOString().slice(0, 10);
  res.writeHead(200, {
    "Content-Type": "text/csv; charset=utf-8",
    "Content-Disposition": `attachment; filename="carbonshift-report-${date}.csv"`,
    "Content-Length": Buffer.byteLength(body),
  });
  res.end(body);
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
    if (w.userId === auth.user.id && w.example) delete workloads[id];
  }
  const examples = exampleWorkflows();
  for (const s of examples) {
    s.userId = auth.user.id;
    workloads[s.id] = addHistory(s, "created", "Example workflow added by reset");
  }
  await writeCollection("workloads", workloads);
  sendJson(res, 200, { ok: true, count: examples.length });
}

// --- Page rendering --------------------------------------------------------
async function pageUser(req) {
  const auth = await loadSessionUser(req);
  if (!auth) return { user: null, unreadCount: 0 };
  const { user } = auth;
  // Same AsyncLocalStorage rule as the API dispatch (see the router note):
  // the Firebase context set inside loadSessionUser does not survive the
  // await back here, so the alerts read runs inside runWithFirebase.
  const readAlerts = async () => {
    const alerts = await readCollection("alerts");
    return Object.values(alerts).filter((a) => a.userId === user.id && !a.read).length;
  };
  const unreadCount = auth.fb ? await runWithFirebase(auth.fb, readAlerts) : await readAlerts();
  return { user, unreadCount };
}

function redirect(res, location) {
  res.writeHead(302, { Location: location });
  res.end();
}

async function renderPage(req, res, pageKey, title, bodyFn, { authRequired = false, fullBleed = false } = {}) {
  const { user, unreadCount } = await pageUser(req);
  if (authRequired && !user) return redirect(res, "/login");
  if ((pageKey === "login" || pageKey === "signup" || pageKey === "forgot-password") && user) return redirect(res, "/overview");
  const body = typeof bodyFn === "function" ? bodyFn() : bodyFn;
  sendHtml(res, 200, layout({ title, body, user, unreadCount, page: pageKey, fullBleed }));
}

async function homeSnapshot() {
  try {
    const intensities = await currentIntensities();
    const live = Object.entries(intensities.values).filter(([, v]) => v.source !== "unavailable");
    const label = (v) => (v.source === "live-uk" ? "live UK grid data" : v.source === "live-fr" ? "live RTE \u00e9CO2mix data" : "live Electricity Maps data");
    const london = intensities.values["eu-west-2"];
    const londonCard = london.source === "unavailable"
      ? `<div class="snapshot-card"><span class="snapshot-label">London grid now</span><strong>Live data unavailable</strong><span class="snapshot-src">UK grid feed is down — scheduling is paused, never guessed.</span></div>`
      : `<div class="snapshot-card"><span class="snapshot-label">London grid now</span><strong>${london.intensity} gCO₂/kWh</strong><span class="snapshot-src">${label(london)}</span></div>`;
    const greenest = live.length
      ? live.slice().sort((a, b) => a[1].intensity - b[1].intensity)[0]
      : null;
    const greenestCard = greenest
      ? `<div class="snapshot-card"><span class="snapshot-label">Greenest region now</span><strong>${greenest[0]} · ${REGIONS[greenest[0]].name}</strong><span class="snapshot-src">${greenest[1].intensity} gCO₂/kWh · ${label(greenest[1])}</span></div>`
      : `<div class="snapshot-card"><span class="snapshot-label">Greenest region now</span><strong>Live data unavailable</strong><span class="snapshot-src">No region has live grid data right now.</span></div>`;
    const priceCard = (() => {
      try {
        const meta = priceTableMeta();
        const date = new Date(meta.fetchedAt).toISOString().slice(0, 10);
        return `<div class="snapshot-card"><span class="snapshot-label">Cloud prices</span><strong>Real AWS on-demand</strong><span class="snapshot-src">AWS Price List · fetched ${date}</span></div>`;
      } catch {
        return `<div class="snapshot-card"><span class="snapshot-label">Cloud prices</span><strong>Price table unavailable</strong><span class="snapshot-src">Real AWS prices could not be loaded.</span></div>`;
      }
    })();
    return `${londonCard}
${greenestCard}
${priceCard}`;
  } catch {
    return `<div class="snapshot-card"><span class="snapshot-label">Grid data</span><strong>Live data unavailable</strong><span class="snapshot-src">The grid data feed could not be reached — scheduling is paused, never guessed.</span></div>`;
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
// Authenticated API dispatch. Called from handleRequest inside
// runWithFirebase(auth.fb, ...) in Firebase mode, so every Firestore call
// below sees the user's ID token (see the note at the call site).
async function routeAuthedApi(req, res, auth, pathname, method, url) {
  if (pathname === "/api/auth/me" && method === "GET") return await apiAuthMe(req, res, auth);
  if (pathname === "/api/auth/me" && method === "PUT") return await apiProfileUpdate(req, res, auth);
  if (pathname === "/api/auth/change-password" && method === "POST") return await apiAuthChangePassword(req, res);
  if (pathname === "/api/auth/resend-verification" && method === "POST") return await apiAuthResendVerification(req, res);
  if (pathname === "/api/auth/delete-account" && method === "POST") return await apiAuthDeleteAccount(req, res);
  if (pathname === "/api/workloads" && method === "GET") return await apiWorkloadsList(req, res, auth);
  if (pathname === "/api/workloads" && method === "POST") {
    if (!(await requireRole(req, res, auth, "create-workload"))) return;
    return await apiWorkloadsCreate(req, res, auth);
  }
  if (pathname === "/api/windows" && method === "GET") return await apiWindows(req, res, auth, url);
  if (pathname === "/api/budgets" && method === "GET") return await apiBudgetsGet(req, res, auth);
  if (pathname === "/api/budgets" && method === "PUT") {
    if (!(await requireRole(req, res, auth, "manage-budgets"))) return;
    return await apiBudgetsPut(req, res, auth);
  }
  if (pathname === "/api/budgets/forecast" && method === "GET") return await apiBudgetsForecastRoute(req, res, auth);
  if (pathname === "/api/alerts" && method === "GET") return await apiAlertsList(req, res, auth);
  if (pathname === "/api/dashboard" && method === "GET") return await apiDashboard(req, res, auth);
  if (pathname === "/api/export" && method === "GET") {
    if (!(await requireRole(req, res, auth, "export"))) return;
    return await apiExport(req, res, auth);
  }
  if (pathname === "/api/export.csv" && method === "GET") {
    if (!(await requireRole(req, res, auth, "export"))) return;
    return await apiExportCsv(req, res, auth);
  }
  if (pathname === "/api/audit" && method === "GET") {
    if (!(await requireRole(req, res, auth, "view-audit"))) return;
    return await apiAuditList(req, res, auth);
  }
  if (pathname === "/api/audit/export.csv" && method === "GET") return await apiAuditExportRoute(req, res, auth);
  if (pathname === "/api/org" && method === "GET") return await apiOrgGet(req, res, auth);
  if (pathname === "/api/org" && method === "PUT") return await apiOrgPut(req, res, auth);
  if (pathname === "/api/settings/reset-sample" && method === "POST") return await apiResetSample(req, res, auth);
  // Billing ingestion + allocation (M1, M4)
  if (pathname === "/api/billing/upload" && method === "POST") return await apiBillingUploadRoute(req, res, auth);
  if (pathname === "/api/billing/summary" && method === "GET") return await apiBillingSummaryRoute(req, res, auth, url);
  if (pathname === "/api/billing/lines" && method === "GET") return await apiBillingLinesRoute(req, res, auth, url);
  if (pathname === "/api/billing/export" && method === "GET") {
    if (!(await requireRole(req, res, auth, "export"))) return;
    return await apiBillingExportRoute(req, res, auth, url);
  }
  if (pathname === "/api/allocation" && method === "GET") return await apiAllocationRoute(req, res, auth);
  // Methodology + reconciliation (M2, M3)
  if (pathname === "/api/methodology" && method === "GET") return sendJson(res, 200, await methodologyDoc());
  if (pathname === "/api/reconciliation" && method === "GET") return await apiReconciliationRoute(req, res, auth, url);
  // Recommendations + backtest (M5, M6)
  if (pathname === "/api/recommendations" && method === "GET") return await apiRecommendationsRoute(req, res, auth);
  if (pathname === "/api/backtest" && method === "GET") return await apiBacktestRoute(req, res, auth, url);
  // Anomalies (M8)
  if (pathname === "/api/anomalies" && method === "GET") return await apiAnomaliesListRoute(req, res, auth);
  if (pathname === "/api/anomalies/detect" && method === "POST") return await apiAnomaliesDetectRoute(req, res, auth);
  // Connections + members (M9, M10)
  if (pathname === "/api/connections" && method === "GET") return await apiConnectionsRoute(req, res, auth);
  if (pathname === "/api/connections/aws" && method === "POST") return await apiConnectionsAwsRoute(req, res, auth);
  if (pathname === "/api/members" && method === "GET") return await apiMembersRoute(req, res, auth);
  if (pathname === "/api/members/invite" && method === "POST") return await apiMembersInviteRoute(req, res, auth);
  // Reports (M11)
  if (pathname === "/api/reports" && method === "GET") return await apiReportsListRoute(req, res, auth);
  if (pathname === "/api/reports" && method === "POST") return await apiReportsCreateRoute(req, res, auth);
  const wlMatch = pathname.match(/^\/api\/workloads\/([^/]+)(\/schedule|\/complete|\/record-actual)?$/);
  if (wlMatch) {
    const [, id, action] = wlMatch;
    if (!action && method === "GET") return await apiWorkloadGet(req, res, auth, id);
    if (!action && method === "PUT") {
      if (!(await requireRole(req, res, auth, "create-workload"))) return;
      return await apiWorkloadUpdate(req, res, auth, id);
    }
    if (!action && method === "DELETE") {
      if (!(await requireRole(req, res, auth, "create-workload"))) return;
      return await apiWorkloadDelete(req, res, auth, id);
    }
    if (action === "/schedule" && method === "POST") {
      if (!(await requireRole(req, res, auth, "schedule"))) return;
      return await apiWorkloadSchedule(req, res, auth, id);
    }
    if (action === "/complete" && method === "POST") {
      if (!(await requireRole(req, res, auth, "schedule"))) return;
      return await apiWorkloadComplete(req, res, auth, id);
    }
    if (action === "/record-actual" && method === "POST") {
      try {
        const workload = await recordActual(auth.user.id, id);
        return sendJson(res, 200, { workload });
      } catch (e) {
        return handlerError(res, e, /not found/i.test(e.message || "") ? 404 : 400);
      }
    }
  }
  const recMatch = pathname.match(/^\/api\/recommendations\/([^/]+)\/(accept|dismiss|snooze)$/);
  if (recMatch && method === "POST") {
    return await apiRecommendationActionRoute(req, res, auth, recMatch[1], recMatch[2]);
  }
  const anMatch = pathname.match(/^\/api\/anomalies\/([^/]+)\/(acknowledge|resolve)$/);
  if (anMatch && method === "POST") {
    return await apiAnomalyActionRoute(req, res, auth, anMatch[1], anMatch[2]);
  }
  const memMatch = pathname.match(/^\/api\/members\/([^/]+)\/(role|remove)$/);
  if (memMatch && method === "POST") {
    if (memMatch[2] === "role") return await apiMembersRoleRoute(req, res, auth, memMatch[1]);
    return await apiMembersRemoveRoute(req, res, auth, memMatch[1]);
  }
  const alMatch = pathname.match(/^\/api\/alerts\/([^/]+)\/read$/);
  if (alMatch && method === "POST") return await apiAlertRead(req, res, auth, alMatch[1]);
  return err(res, 404, "API route not found");
}

export function createServer() {
  // The dispatch is async; every handler call is awaited, so a rejection
  // lands in the catch below with its real message instead of escaping to
  // the outer catch in createServer, which can only answer "Server error".
  // (A bare `return apiXxx(...)` without await used to do exactly that —
  // it hid every production auth failure behind a generic toast.)
  return http.createServer((req, res) => {
    handleRequest(req, res).catch((e) => {
      console.error(e);
      if (!res.headersSent) err(res, 500, "Server error");
    });
  });
}

async function handleRequest(req, res) {
    // Security headers on every response.
    const origWriteHead = res.writeHead.bind(res);
    res.writeHead = (status, headers) => origWriteHead(status, { ...SECURITY_HEADERS, ...(headers || {}) });
    try {
      const url = new URL(req.url, `http://${req.headers.host || "localhost"}`);
      const pathname = url.pathname;
      const method = req.method;

      // Health + auth APIs (public)
      if (pathname === "/api/health" && method === "GET") return await apiHealth(req, res);
      if (pathname === "/api/auth/signup" && method === "POST") return await apiAuthSignup(req, res);
      if (pathname === "/api/auth/login" && method === "POST") return await apiAuthLogin(req, res);
      if (pathname === "/api/auth/logout" && method === "POST") return await apiAuthLogout(req, res);
      if (pathname === "/api/auth/forgot-password" && method === "POST") return await apiAuthForgotPassword(req, res);
      if (pathname === "/api/auth/google" && method === "POST") return await apiAuthGoogle(req, res);
      // Contact form is public: visitors are not signed in. (It was inside
      // the authenticated block before; logged-out submissions failed 401.)
      if (pathname === "/api/contact" && method === "POST") {
        const body = await readBody(req);
        if (!body.name || !isValidEmail(body.email || "") || !body.message) return err(res, 400, "Name, a valid email, and a message are required");
        // Messages are stored (operator inbox), not discarded — the form
        // promises a reply, so the message must be retrievable.
        const msg = { id: `msg_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`, name: String(body.name).slice(0, 120), email: String(body.email).slice(0, 120), message: String(body.message).slice(0, 5000), createdAt: new Date().toISOString() };
        if (firebaseEnabled()) {
          await fsCreatePublicDoc("messages", msg.id, msg);
        } else {
          // The collection starts as {} for a missing file — normalise to an array.
          const stored = await readCollection("messages");
          const messages = Array.isArray(stored) ? stored : [];
          messages.push(msg);
          await writeCollection("messages", messages);
        }
        return sendJson(res, 200, { ok: true });
      }

      // Authenticated APIs. In Firebase mode the whole dispatch runs inside
      // runWithFirebase(auth.fb, ...) so the Firestore calls see the user's
      // ID token: AsyncLocalStorage's enterWith (used inside loadSessionUser)
      // does NOT survive the await back to this router, so without the wrap
      // every authenticated Firestore call failed with "Firebase context is
      // required for this request" — the dashboard 401'd even with a valid
      // session. In fallback mode there is no Firebase context to set.
      if (pathname.startsWith("/api/")) {
        const auth = await requireAuth(req, res);
        if (!auth) return;
        if (auth.fb) return await runWithFirebase(auth.fb, () => routeAuthedApi(req, res, auth, pathname, method, url));
        return await routeAuthedApi(req, res, auth, pathname, method, url);
      }

      // Static assets (Strata brand SVGs are served for the light-theme header;
      // /img/ holds the homepage section illustrations).
      if (pathname === "/favicon.svg" || pathname === "/manifest.json" || pathname === "/sw.js" ||
          pathname === "/style.css" || pathname === "/app.js" || pathname === "/logo3d.js" || pathname.startsWith("/icons/") ||
          pathname.startsWith("/img/") ||
          pathname === "/logo-brand-strata-lockup-dark.svg" || pathname === "/logo-brand-strata-lockup-light.svg" ||
          pathname === "/logo-brand-strata-mark-dark.svg" || pathname === "/logo-brand-strata-mark-light.svg") {
        return await serveStatic(req, res, pathname);
      }

      // Pages
      if (method !== "GET") return err(res, 404, "Not found");
      switch (pathname) {
        case "/":
          return await renderPage(req, res, "home", "Carbon-aware cloud workload scheduling",
            pages.home(await homeSnapshot()), { fullBleed: true });
        case "/signup": return await renderPage(req, res, "signup", "Create account", pages.signup());
        case "/login": return await renderPage(req, res, "login", "Log in", pages.login());
        case "/forgot-password": return await renderPage(req, res, "forgot-password", "Reset your password", pages.forgotPassword());
        case "/overview": return await renderPage(req, res, "overview", "Overview", pages.overview(), { authRequired: true });
        case "/explorer": return await renderPage(req, res, "explorer", "Explorer", pages.explorer(), { authRequired: true });
        case "/allocation": return await renderPage(req, res, "allocation", "Allocation", pages.allocation(), { authRequired: true });
        case "/recommendations": return await renderPage(req, res, "recommendations", "Recommendations", pages.recommendations(), { authRequired: true });
        case "/budgets": return await renderPage(req, res, "budgets", "Budgets & Alerts", pages.budgetsAlerts(), { authRequired: true });
        case "/anomalies": return await renderPage(req, res, "anomalies", "Anomalies", pages.anomalies(), { authRequired: true });
        case "/reports": return await renderPage(req, res, "reports", "Reports & Exports", pages.reports(), { authRequired: true });
        case "/methodology": return await renderPage(req, res, "methodology", "Methodology", pages.methodology(), { authRequired: true });
        case "/settings": return await renderPage(req, res, "settings", "Settings", pages.settings(), { authRequired: true });
        // Legacy IA redirects (old bookmarks keep working).
        case "/dashboard": return redirect(res, "/overview");
        case "/workloads": return redirect(res, "/explorer");
        case "/schedule": return redirect(res, "/recommendations");
        case "/alerts": return redirect(res, "/budgets");
        case "/history": return redirect(res, "/reports");
        case "/privacy": return await renderPage(req, res, "privacy", "Privacy Policy", pages.privacy());
        case "/terms": return await renderPage(req, res, "terms", "Terms of Service", pages.terms());
        case "/contact": return await renderPage(req, res, "contact", "Contact & About", pages.contact());
        default: {
          const detail = pathname.match(/^\/workloads\/([^/]+)$/);
          if (detail) {
            return await renderPage(req, res, "workload-detail", "Workload",
              pages.workloadDetail(detail[1]), { authRequired: true });
          }
          return sendHtml(res, 404, layout({ title: "Page not found", body: `<section class="page-head"><h1>Page not found</h1><p class="muted">That page does not exist. <a href="/">Go home</a></p></section>`, page: "404" }));
        }
      }
    } catch (e) {
      // Known errors (with a status) carry a human message written for the
      // user — return it. Unexpected errors get a human message too; the
      // technical detail stays in the server log, never in a toast.
      console.error(e);
      if (!res.headersSent) err(res, e.status || 500, e.status ? (e.message || "Request failed") : "Something went wrong on our side. Please try again.");
    }
}

const server = createServer();
export default server;

if (import.meta.url === `file://${process.argv[1]}`) {
  server.listen(PORT, () => {
    console.log(`CarbonShift v${VERSION} listening on http://localhost:${PORT} (storage: ${storageKind()})`);
  });
}

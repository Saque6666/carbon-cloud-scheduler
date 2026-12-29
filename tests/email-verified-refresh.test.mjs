// CarbonShift email-verification refresh tests — node:test + node:assert.
// Pins the stale-flag bug: a profile's emailVerified was written at signup
// (false) and only refreshed at login, so a user who verified while already
// signed in stayed blocked by the scheduling gate until they logged out and
// back in. The fix refreshes the flag from Firebase Auth on every
// authenticated request while the stored flag is false.
//
// The server runs in Firebase mode with stubbed Identity Toolkit +
// Firestore REST calls (in-memory doc store), so no live credentials or
// network are needed. Sessions live in local JSON in both modes, so the
// test seeds a session + profile directly.

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "carbonshift-test-verify-"));
process.env.CARBONSHIFT_DATA_DIR = tmpDir;
process.env.FIREBASE_API_KEY = "test-key";
process.env.FIREBASE_PROJECT_ID = "test-project";

const realFetch = globalThis.fetch;

// --- In-memory Firestore + Identity Toolkit stub ---------------------------
const docs = new Map(); // path -> decoded document object
const writes = []; // recorded Firestore writes { path, doc }
let lookupVerified = true;
let lookupCalls = 0;

function stubResponse(json, status = 200) {
  return { ok: status >= 200 && status < 300, status, json: async () => json };
}

const { encodeFields, decodeFields } = await import("../src/firebase.mjs");

globalThis.fetch = async (url, opts) => {
  const u = String(url);
  if (u.includes("identitytoolkit.googleapis.com/v1/accounts:lookup")) {
    lookupCalls += 1;
    const body = JSON.parse(opts.body || "{}");
    return stubResponse({ users: [{ localId: body.idToken === "id-token-a" ? "uid-a" : "uid-b", email: "a@example.com", emailVerified: lookupVerified }] });
  }
  if (u.includes("firestore.googleapis.com/v1/projects/test-project/databases/(default)/documents/")) {
    const docPath = decodeURIComponent(u.split("/documents/")[1].split("?")[0]);
    const method = opts?.method || "GET";
    if (method === "GET") {
      const doc = docs.get(docPath);
      if (!doc) return stubResponse({}, 404);
      return stubResponse({ name: docPath, fields: encodeFields(doc) });
    }
    if (method === "PATCH" || method === "POST") {
      const incoming = decodeFields(JSON.parse(opts.body || "{}").fields || {});
      const merged = { ...(docs.get(docPath) || {}), ...incoming };
      docs.set(docPath, merged);
      writes.push({ path: docPath, doc: { ...merged } });
      return stubResponse({ name: docPath, fields: encodeFields(merged) });
    }
    return stubResponse({}, 404);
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

async function req(pathname, { cookie } = {}) {
  const headers = {};
  if (cookie) headers.Cookie = cookie;
  const res = await fetch(`${base}${pathname}`, { headers, redirect: "manual" });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* plain text */ }
  return { status: res.status, json, text };
}

function seedUser(uid, token) {
  docs.set(`users/${uid}`, {
    id: uid, name: "Test User", email: `${uid}@example.com`, defaultRegion: "ap-southeast-1",
    timezone: "UTC", createdAt: new Date().toISOString(), seeded: true, emailVerified: false,
  });
  const sessions = { [crypto.createHash("sha256").update(token).digest("hex")]: {
    userId: uid, createdAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + 30 * 24 * 3600_000).toISOString(),
    fbIdToken: uid === "uid-a" ? "id-token-a" : "id-token-b",
    fbRefreshToken: "refresh-token", fbTokenExpiry: Math.floor(Date.now() / 1000) + 3600,
  } };
  fs.writeFileSync(path.join(tmpDir, "sessions.json"), JSON.stringify(sessions));
  return `cs_session=${token}`;
}

test("a verification that happened after signup takes effect without re-login", async () => {
  lookupVerified = true;
  lookupCalls = 0;
  writes.length = 0;
  const cookie = seedUser("uid-a", "token-a");

  // Stored flag is false; Firebase Auth says verified. The very next
  // authenticated request must return the refreshed flag — this is what
  // the scheduling gate reads, so a stale false would block scheduling.
  const me = await req("/api/auth/me", { cookie });
  assert.equal(me.status, 200, JSON.stringify(me.json));
  assert.equal(me.json.user.emailVerified, true);

  // The refresh is persisted, not just in-memory: the profile write went
  // to Firestore with emailVerified true.
  assert.ok(writes.some((w) => w.path === "users/uid-a" && w.doc.emailVerified === true), JSON.stringify(writes));
  assert.equal(docs.get("users/uid-a").emailVerified, true);

  // Once verified, no further Auth lookup is needed on later requests.
  const callsAfterFirst = lookupCalls;
  assert.equal(callsAfterFirst, 1);
  const me2 = await req("/api/auth/me", { cookie });
  assert.equal(me2.json.user.emailVerified, true);
  assert.equal(lookupCalls, callsAfterFirst);
});

test("an unverified account keeps the false flag and no write happens", async () => {
  lookupVerified = false;
  lookupCalls = 0;
  writes.length = 0;
  const cookie = seedUser("uid-b", "token-b");

  const me = await req("/api/auth/me", { cookie });
  assert.equal(me.status, 200, JSON.stringify(me.json));
  assert.equal(me.json.user.emailVerified, false);
  assert.equal(writes.length, 0, "no profile write when Firebase still says unverified");
  assert.equal(docs.get("users/uid-b").emailVerified, false);
});

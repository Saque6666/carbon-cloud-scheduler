// Signup/login must tell the truth when the session cannot be saved after
// Firebase Auth already succeeded. Firebase is stubbed at the fetch layer;
// the Blob store is stubbed to fail, which is exactly the production failure
// (a private store rejecting the session write). Regression test for the
// live defect where signup returned a bare "Server error" while actually
// creating the account, and login always failed the same way.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "carbonshift-auth-test-"));
process.env.CARBONSHIFT_DATA_DIR = tmpDir;
process.env.FIREBASE_API_KEY = "test-api-key";
process.env.FIREBASE_PROJECT_ID = "carbonshift-edc4b";
process.env.BLOB_READ_WRITE_TOKEN = "vercel_blob_rw_store123_secret456";

const realFetch = globalThis.fetch;
// Flip to false in the context test so Blob writes succeed there; the
// truthfulness tests above need the Blob store to fail.
let blobPutShouldFail = true;
const blobStore = {};
const fsStore = {};
globalThis.fetch = async (url, opts) => {
  const u = String(url);
  const body = opts?.body ? JSON.parse(opts.body) : {};
  if (u.includes("identitytoolkit.googleapis.com/v1/accounts:signUp")) {
    return { ok: true, status: 200, json: async () => ({ localId: "uid_test1", idToken: "id-token", refreshToken: "refresh-token", expiresIn: "3600" }) };
  }
  if (u.includes("identitytoolkit.googleapis.com/v1/accounts:signInWithPassword")) {
    return { ok: true, status: 200, json: async () => ({ localId: "uid_test1", idToken: "id-token", refreshToken: "refresh-token", expiresIn: "3600" }) };
  }
  if (u.includes("identitytoolkit.googleapis.com/v1/accounts:lookup")) {
    return { ok: true, status: 200, json: async () => ({ users: [{ localId: "uid_test1", email: body.email || "t@example.com", emailVerified: false }] }) };
  }
  if (u.includes("identitytoolkit.googleapis.com/v1/accounts:sendOobCode")) {
    return { ok: true, status: 200, json: async () => ({}) };
  }
  if (u.includes("firestore.googleapis.com")) {
    // In-memory Firestore: docs persist by path, so a profile written at
    // signup is readable by the next request — like the real API.
    const docPath = decodeURIComponent(new URL(u).pathname.split("/documents/")[1] || "");
    const method = opts?.method || "GET";
    if (method === "GET") {
      const fields = fsStore[docPath];
      if (!fields) return { ok: false, status: 404, json: async () => ({}) };
      return { ok: true, status: 200, json: async () => ({ name: docPath, fields }) };
    }
    if (method === "PATCH") {
      if (!fsStore[docPath]) return { ok: false, status: 404, json: async () => ({}) };
      fsStore[docPath] = { ...fsStore[docPath], ...body.fields };
      return { ok: true, status: 200, json: async () => ({ name: docPath, fields: fsStore[docPath] }) };
    }
    // POST create (documentId query param).
    const docId = new URL(u).searchParams.get("documentId");
    const parent = docPath;
    const full = docId ? `${parent}/${docId}` : parent;
    fsStore[full] = body.fields || {};
    return { ok: true, status: 200, json: async () => ({ name: full, fields: fsStore[full] }) };
  }
  if (u.includes("api.carbonintensity.org.uk")) {
    if (u.includes("/regional/england")) {
      return { ok: true, status: 200, json: async () => ({ data: [{ data: [{ from: new Date().toISOString(), intensity: { forecast: 200, actual: 200, index: "low" } }] }] }) };
    }
    return { ok: true, status: 200, json: async () => ({ data: [] }) };
  }
  if (u.includes("opendata.reseaux-energies.fr")) {
    return { ok: false, status: 503, json: async () => ({}) };
  }
  if (u.includes("blob.vercel-storage.com")) {
    // In-memory Blob store: PUT persists, GET reads it back — otherwise the
    // session written at signup could never be found by the next request.
    if ((opts?.method || "GET") === "PUT") {
      if (blobPutShouldFail) {
        return { ok: false, status: 400, text: async () => '{"error":{"code":"bad_request","message":"Cannot use public access on a private store."}}' };
      }
      const m = u.match(/pathname=([^&]+)/);
      const key = m ? decodeURIComponent(m[1]) : "unknown";
      blobStore[key] = JSON.parse(opts.body);
      return { ok: true, status: 200, json: async () => ({ url: "https://store123.private.blob.vercel-storage.com/carbonshift/sessions.json" }) };
    }
    const key = new URL(u).pathname.slice(1);
    if (blobStore[key]) return { ok: true, status: 200, json: async () => blobStore[key] };
    return { ok: false, status: 404, text: async () => "not found" };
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
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* plain text */ }
  const setCookie = res.headers.get("set-cookie");
  return { status: res.status, json, text, cookie: setCookie ? setCookie.split(";")[0] : null };
}

test("signup that fails after Auth creation says the account was created", async () => {
  const r = await req("/api/auth/signup", {
    method: "POST",
    body: { name: "Truth Test", email: "truth-test@example.com", password: "TestPass123!", defaultRegion: "ap-southeast-1", timezone: "UTC" },
  });
  assert.equal(r.status, 500, JSON.stringify(r.json));
  assert.equal(r.json.error, "Your account was created, but we couldn't start your session. Please log in.");
});

test("login that fails after Auth succeeds says the session could not be saved", async () => {
  const r = await req("/api/auth/login", {
    method: "POST",
    body: { email: "truth-test@example.com", password: "TestPass123!" },
  });
  assert.equal(r.status, 500, JSON.stringify(r.json));
  assert.equal(r.json.error, "Login succeeded, but we couldn't save your session. Please try again.");
});

test("authenticated Firebase requests keep their context: dashboard loads after signup", async () => {
  // Regression test for the live defect where a valid session 401'd on
  // /api/dashboard with "Firebase context is required for this request":
  // the context set inside loadSessionUser did not survive the await back
  // to the router, so every authenticated Firestore call failed.
  blobPutShouldFail = false;
  const s = await req("/api/auth/signup", {
    method: "POST",
    body: { name: "Context Test", email: "context-test@example.com", password: "TestPass123!", defaultRegion: "ap-southeast-1", timezone: "UTC" },
  });
  assert.equal(s.status, 201, JSON.stringify(s.json));
  assert.ok(s.cookie, "signup must set a session cookie");
  const me = await req("/api/auth/me", { cookie: s.cookie });
  assert.equal(me.status, 200, JSON.stringify(me.json));
  assert.equal(me.json.user.email, "context-test@example.com");
  const d = await req("/api/dashboard", { cookie: s.cookie });
  assert.equal(d.status, 200, JSON.stringify(d.json));
  assert.equal(d.json.firebase, true);
  assert.ok(d.json.totals, "dashboard must return totals");
});

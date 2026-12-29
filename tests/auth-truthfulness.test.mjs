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
    return { ok: true, status: 200, json: async () => ({ name: "projects/carbonshift-edc4b/databases/(default)/documents/users/uid_test1", fields: {} }) };
  }
  if (u.includes("blob.vercel-storage.com")) {
    if ((opts?.method || "GET") === "PUT") {
      return { ok: false, status: 400, text: async () => '{"error":{"code":"bad_request","message":"Cannot use public access on a private store."}}' };
    }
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

async function req(pathname, { method = "GET", body } = {}) {
  const res = await fetch(`${base}${pathname}`, {
    method,
    headers: { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* plain text */ }
  return { status: res.status, json, text };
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

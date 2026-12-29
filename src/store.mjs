// CarbonShift storage layer.
//
// Two backends, one interface (readCollection / writeCollection):
//   - Firebase (production, when FIREBASE_API_KEY + FIREBASE_PROJECT_ID are
//     set): Firebase Auth for credentials, Cloud Firestore for user data.
//     The server acts with the user's own Firebase ID token, carried in a
//     per-request context (AsyncLocalStorage), so Firestore security rules
//     (firestore.rules) enforce per-user isolation.
//   - Fallback (local dev, and any deployment without Firebase config):
//     scrypt auth + Vercel Blob when BLOB_READ_WRITE_TOKEN is set, otherwise
//     local JSON files under data/.
//
// Sessions live in the Blob/local store in BOTH modes, keyed by token hash:
// { userId, createdAt, expiresAt, fbIdToken?, fbRefreshToken?, fbTokenExpiry? }.
// That breaks the chicken-and-egg: requireAuth reads the session without a
// Firebase token, then the session yields the Firebase tokens for Firestore.
//
// Firestore layout (see src/firebase.mjs + firestore.rules):
//   users/{uid}                  profile {id,name,email,defaultRegion,createdAt,seeded,emailVerified}
//   users/{uid}/store/workloads  {items: {workloadId: workload}}
//   users/{uid}/store/budgets    {moneyBudgetUsd, carbonBudgetKg}
//   users/{uid}/store/alerts     {items: {alertId: alert}}
//   users/{uid}/store/org        {companyName, department}
//   users/{uid}/store/audit      {items: {entryId: entry}}
//   users/{uid}/store/billing    {items: {lineId: billingLine}} (CUR/FOCUS lines)
//   users/{uid}/store/billingmeta {lastImportAt, lastSource, linesCount, invoiceMonth, invoiceTotalUsd, reconciledDiffUsd, reconciledAt}
//   users/{uid}/store/anomalies  {items: {anomalyId: anomaly}}
//   users/{uid}/store/reports    {items: {reportId: reportMeta}}
//   users/{uid}/store/connections {aws: {status, externalId, roleArn, curDetected, lastSyncAt, note}, electricityMaps: {configured}}
//   users/{uid}/store/members    {members: [{email, role, status, invitedAt, joinedAt}]}
//   messages/{messageId}         {name, email, message, createdAt} (public create only)

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { AsyncLocalStorage } from "node:async_hooks";
import { firebaseEnabled, fsGetDoc, fsSetDoc, fsDeleteDoc } from "./firebase.mjs";

const COLLECTIONS = ["users", "workloads", "budgets", "alerts", "org", "audit", "messages", "sessions", "billing", "billingmeta", "anomalies", "reports", "connections", "members"];
const BLOB_PREFIX = "carbonshift/";
const BLOB_API = "https://blob.vercel-storage.com";

// Per-request Firebase context: { uid, idToken }. Set by requireAuth (and by
// signup/login once they hold a fresh token). AsyncLocalStorage keeps it
// request-scoped even with concurrent requests.
const fbAls = new AsyncLocalStorage();
export function runWithFirebase(fb, fn) {
  return fbAls.run(fb, fn);
}
export function enterFirebaseContext(fb) {
  fbAls.enterWith(fb);
}
export function firebaseContext() {
  return fbAls.getStore() || null;
}

function useBlob() {
  return Boolean(process.env.BLOB_READ_WRITE_TOKEN);
}

export function storageKind() {
  if (firebaseEnabled()) return "firestore";
  return useBlob() ? "vercel-blob" : "local";
}

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// Overridable for tests (CARBONSHIFT_DATA_DIR) so test runs never touch
// real local data.
const DATA_DIR = process.env.CARBONSHIFT_DATA_DIR || path.join(__dirname, "..", "data");

function localPath(collection) {
  return path.join(DATA_DIR, `${collection}.json`);
}

async function localRead(collection) {
  try {
    const raw = await fs.promises.readFile(localPath(collection), "utf8");
    return JSON.parse(raw);
  } catch (err) {
    if (err.code === "ENOENT") return {};
    throw err;
  }
}

async function localWrite(collection, data) {
  await fs.promises.mkdir(DATA_DIR, { recursive: true });
  const tmp = `${localPath(collection)}.tmp-${process.pid}`;
  await fs.promises.writeFile(tmp, JSON.stringify(data, null, 2), "utf8");
  await fs.promises.rename(tmp, localPath(collection));
}

// --- Vercel Blob REST helpers ---------------------------------------------
// The Blob store is PRIVATE. The REST API defaults to public access, which a
// private store rejects with 400 ("Cannot use public access on a private
// store") — that 400 broke every login and signup in production, because
// sessions live in Blob (createSession writes sessions.json). The calls below
// match the @vercel/blob 2.9.0 SDK, verified from its published source:
//   PUT  https://blob.vercel-storage.com/?pathname=<key>
//        headers: Authorization: Bearer <token>, x-api-version: 13,
//        x-vercel-blob-access: private, x-add-random-suffix: 0,
//        x-allow-overwrite: 1 (sessions.json is rewritten on every login),
//        x-content-type: application/json
//   GET  https://<storeId>.private.blob.vercel-storage.com/<key>?cache=0
//        header: Authorization: Bearer <token>
//        (storeId is the 4th "_"-segment of the read-write token, as the SDK
//        parses it; cache=0 keeps session reads fresh.)
// A public store would have silently published sessions.json — which holds
// live Firebase refresh tokens — so the store stays private and the client
// declares private access on every call.
const BLOB_API_VERSION = "13";

export function blobStoreId() {
  const token = process.env.BLOB_READ_WRITE_TOKEN || "";
  const parts = token.split("_");
  return parts.length >= 4 ? parts[3] : "";
}

function blobRequestError(method, key, status, text) {
  return new Error(`Blob ${method} ${key} failed: HTTP ${status} ${text.slice(0, 200)}`);
}

export async function blobPut(key, data) {
  const url = `${BLOB_API}/?pathname=${encodeURIComponent(key)}`;
  const res = await fetch(url, {
    method: "PUT",
    headers: {
      Authorization: `Bearer ${process.env.BLOB_READ_WRITE_TOKEN}`,
      "x-api-version": BLOB_API_VERSION,
      "x-vercel-blob-access": "private",
      "x-add-random-suffix": "0",
      "x-allow-overwrite": "1",
      "x-content-type": "application/json",
      "Content-Type": "application/json",
    },
    body: JSON.stringify(data),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw blobRequestError("PUT", key, res.status, text);
  }
  const json = await res.json().catch(() => ({}));
  return json.url;
}

export async function blobGet(key) {
  const token = process.env.BLOB_READ_WRITE_TOKEN;
  const storeId = blobStoreId();
  const path = key.split("/").map(encodeURIComponent).join("/");
  const url = storeId
    ? `https://${storeId}.private.blob.vercel-storage.com/${path}?cache=0`
    : `${BLOB_API}/${key}`;
  const res = await fetch(url, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (res.status === 404) return {};
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw blobRequestError("GET", key, res.status, text);
  }
  return res.json();
}

async function blobOrLocalRead(collection) {
  if (useBlob()) return blobGet(`${BLOB_PREFIX}${collection}.json`);
  return localRead(collection);
}

async function blobOrLocalWrite(collection, data) {
  if (useBlob()) {
    await blobPut(`${BLOB_PREFIX}${collection}.json`, data);
    return;
  }
  await localWrite(collection, data);
}

// --- Firestore routing -------------------------------------------------------
// Map collections are stored as one document per user; the interface stays
// "the whole collection as an object" so the rest of the server is unchanged.
// In Firebase mode a read returns only the current user's slice.
const MAP_DOCS = new Set(["workloads", "alerts", "audit", "billing", "anomalies", "reports"]);
const SINGLE_DOCS = new Set(["budgets", "org", "billingmeta", "connections", "members"]);

async function firebaseRead(collection) {
  const fb = firebaseContext();
  if (!fb) throw Object.assign(new Error("Firebase context is required for this request"), { status: 401 });
  if (collection === "users") {
    const profile = await fsGetDoc(fb.idToken, `users/${fb.uid}`);
    return profile ? { [fb.uid]: profile } : {};
  }
  if (MAP_DOCS.has(collection)) {
    const doc = await fsGetDoc(fb.idToken, `users/${fb.uid}/store/${collection}`);
    return (doc && doc.items) || {};
  }
  if (SINGLE_DOCS.has(collection)) {
    const doc = await fsGetDoc(fb.idToken, `users/${fb.uid}/store/${collection}`);
    return doc ? { [fb.uid]: doc } : {};
  }
  throw new Error(`Collection ${collection} is not stored in Firestore`);
}

async function firebaseWrite(collection, data) {
  const fb = firebaseContext();
  if (!fb) throw Object.assign(new Error("Firebase context is required for this request"), { status: 401 });
  if (collection === "users") {
    const profile = data[fb.uid];
    if (!profile) throw new Error("Cannot write another user's profile");
    const { passwordHash, sessions, ...safe } = profile;
    await fsSetDoc(fb.idToken, `users/${fb.uid}`, safe);
    return;
  }
  if (MAP_DOCS.has(collection)) {
    await fsSetDoc(fb.idToken, `users/${fb.uid}/store/${collection}`, { items: data });
    return;
  }
  if (SINGLE_DOCS.has(collection)) {
    const record = data[fb.uid] || {};
    await fsSetDoc(fb.idToken, `users/${fb.uid}/store/${collection}`, record);
    return;
  }
  throw new Error(`Collection ${collection} is not stored in Firestore`);
}

// Delete every Firestore document owned by a user (account deletion).
export async function firebaseDeleteUserData(fb) {
  for (const name of [...MAP_DOCS, ...SINGLE_DOCS]) {
    await fsDeleteDoc(fb.idToken, `users/${fb.uid}/store/${name}`);
  }
  await fsDeleteDoc(fb.idToken, `users/${fb.uid}`);
}

// --- Public API ------------------------------------------------------------
// A collection is a plain object: { [id]: record } for users/workloads,
// { [userId]: record } for budgets, { [id]: alert } for alerts.
export async function readCollection(collection) {
  if (!COLLECTIONS.includes(collection)) throw new Error(`Unknown collection: ${collection}`);
  // Sessions are Blob/local in both modes (see header).
  if (collection === "sessions") return blobOrLocalRead(collection);
  // Messages are never read by the server in Firebase mode.
  if (collection === "messages" && firebaseEnabled()) return {};
  if (firebaseEnabled()) return firebaseRead(collection);
  return blobOrLocalRead(collection);
}

export async function writeCollection(collection, data) {
  if (!COLLECTIONS.includes(collection)) throw new Error(`Unknown collection: ${collection}`);
  if (collection === "sessions") {
    await blobOrLocalWrite(collection, data);
    return;
  }
  if (collection === "messages" && firebaseEnabled()) {
    throw new Error("Contact messages are written one at a time in Firebase mode (fsCreatePublicDoc)");
  }
  if (firebaseEnabled()) {
    await firebaseWrite(collection, data);
    return;
  }
  await blobOrLocalWrite(collection, data);
}

// Read-modify-write helper: fn receives the collection object and returns
// the new object (or mutates and returns it). Returns the new object.
export async function updateCollection(collection, fn) {
  const current = await readCollection(collection);
  const next = (await fn(current)) ?? current;
  await writeCollection(collection, next);
  return next;
}

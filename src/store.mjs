// CarbonShift storage layer.
// Vercel Blob when BLOB_READ_WRITE_TOKEN is set (production), otherwise
// local JSON files under data/ (local dev only). Same document model in both:
// one JSON document per collection, keyed by user id where applicable.
//
// Blob implementation uses the Vercel Blob REST API directly (PUT/GET/HEAD
// with the token as Bearer auth) so there is no SDK dependency. Blob keys:
//   carbonshift/users.json, carbonshift/workloads.json,
//   carbonshift/budgets.json, carbonshift/alerts.json
// Reads go through the public blob URL returned at write time (stored in an
// index file) — the store is private, so reads use the REST download endpoint
// with the token instead.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const COLLECTIONS = ["users", "workloads", "budgets", "alerts"];
const BLOB_PREFIX = "carbonshift/";
const BLOB_API = "https://blob.vercel-storage.com";

function useBlob() {
  return Boolean(process.env.BLOB_READ_WRITE_TOKEN);
}

export function storageKind() {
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
async function blobRequest(pathname, { method = "GET", body, headers = {} } = {}) {
  const token = process.env.BLOB_READ_WRITE_TOKEN;
  const res = await fetch(`${BLOB_API}${pathname}`, {
    method,
    headers: { Authorization: `Bearer ${token}`, ...headers },
    body,
  });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`Blob ${method} ${pathname} failed: HTTP ${res.status} ${text.slice(0, 200)}`);
  }
  return res;
}

// Upload (PUT) a document; returns the blob URL.
async function blobPut(key, data) {
  const res = await blobRequest(`/${key}`, {
    method: "PUT",
    headers: {
      "x-api-version": "7",
      "Content-Type": "application/json",
      "x-add-random-suffix": "0",
    },
    body: JSON.stringify(data),
  });
  const json = await res.json();
  return json.url;
}

// Download a document by key. 404 => empty collection (not an error).
async function blobGet(key) {
  const res = await fetch(`${BLOB_API}/${key}`, {
    headers: { Authorization: `Bearer ${process.env.BLOB_READ_WRITE_TOKEN}` },
  });
  if (res.status === 404) return {};
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`Blob GET ${key} failed: HTTP ${res.status} ${text.slice(0, 200)}`);
  }
  return res.json();
}

// --- Public API ------------------------------------------------------------
// A collection is a plain object: { [id]: record } for users/workloads,
// { [userId]: record } for budgets, { [id]: alert } for alerts.
export async function readCollection(collection) {
  if (!COLLECTIONS.includes(collection)) throw new Error(`Unknown collection: ${collection}`);
  if (useBlob()) return blobGet(`${BLOB_PREFIX}${collection}.json`);
  return localRead(collection);
}

export async function writeCollection(collection, data) {
  if (!COLLECTIONS.includes(collection)) throw new Error(`Unknown collection: ${collection}`);
  if (useBlob()) {
    await blobPut(`${BLOB_PREFIX}${collection}.json`, data);
    return;
  }
  await localWrite(collection, data);
}

// Read-modify-write helper: fn receives the collection object and returns
// the new object (or mutates and returns it). Returns the new object.
export async function updateCollection(collection, fn) {
  const current = await readCollection(collection);
  const next = (await fn(current)) ?? current;
  await writeCollection(collection, next);
  return next;
}

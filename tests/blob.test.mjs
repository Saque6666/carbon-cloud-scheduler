// Tests for the Vercel Blob REST client (src/store.mjs) — the private-store
// fix. No live credentials: fetch is stubbed and the token is fake.
// Background: sessions live in Blob, and the store is private. The old client
// uploaded with the REST API's public default, which a private store rejects
// with 400 — and that 400 broke every login and signup in production
// (createSession writes sessions.json). The calls below pin the @vercel/blob
// 2.9.0 SDK behaviour, verified from its published source.
import test from "node:test";
import assert from "node:assert/strict";

process.env.BLOB_READ_WRITE_TOKEN = "vercel_blob_rw_store123_secret456";

const calls = [];
globalThis.fetch = async (url, opts) => {
  calls.push({ url: String(url), opts: opts || {} });
  if ((opts?.method || "GET") === "PUT") {
    return {
      ok: true,
      status: 200,
      json: async () => ({ url: "https://store123.private.blob.vercel-storage.com/carbonshift/sessions.json" }),
    };
  }
  return { ok: true, status: 200, json: async () => ({ abc: 1 }) };
};

const { blobPut, blobGet, blobStoreId } = await import("../src/store.mjs");

test("blob store id is parsed from the token", () => {
  assert.equal(blobStoreId(), "store123");
});

test("blobPut declares private access on a private store", async () => {
  calls.length = 0;
  await blobPut("carbonshift/sessions.json", { a: 1 });
  assert.equal(calls.length, 1);
  const c = calls[0];
  assert.equal(c.opts.method, "PUT");
  assert.ok(c.url.startsWith("https://blob.vercel-storage.com/?pathname="), c.url);
  assert.ok(c.url.includes("pathname=carbonshift%2Fsessions.json"), c.url);
  assert.equal(c.opts.headers["x-vercel-blob-access"], "private");
  assert.equal(c.opts.headers["x-allow-overwrite"], "1");
  assert.equal(c.opts.headers["x-add-random-suffix"], "0");
  assert.equal(c.opts.headers["x-api-version"], "13");
  assert.equal(c.opts.headers.Authorization, "Bearer vercel_blob_rw_store123_secret456");
  assert.equal(c.opts.body, JSON.stringify({ a: 1 }));
});

test("blobGet reads from the private store host", async () => {
  calls.length = 0;
  const data = await blobGet("carbonshift/sessions.json");
  assert.deepEqual(data, { abc: 1 });
  assert.equal(
    calls[0].url,
    "https://store123.private.blob.vercel-storage.com/carbonshift/sessions.json?cache=0",
  );
  assert.equal(calls[0].opts.headers.Authorization, "Bearer vercel_blob_rw_store123_secret456");
});

test("blobGet returns {} on 404 (missing file = empty collection)", async () => {
  globalThis.fetch = async () => ({ ok: false, status: 404, text: async () => "not found" });
  assert.deepEqual(await blobGet("carbonshift/sessions.json"), {});
});

test("blobPut surfaces a store error instead of swallowing it", async () => {
  globalThis.fetch = async () => ({
    ok: false,
    status: 400,
    text: async () => '{"error":{"code":"bad_request","message":"Cannot use public access"}}',
  });
  await assert.rejects(blobPut("carbonshift/sessions.json", {}), /Blob PUT .* HTTP 400/);
});

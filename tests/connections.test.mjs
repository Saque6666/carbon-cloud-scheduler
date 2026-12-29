// Tests for read-only onboarding + members + audit export
// (src/connections.mjs, src/api-security.mjs).
// Uses an isolated temp data dir (CARBONSHIFT_DATA_DIR) and no Firebase
// config, so the local store is used and no live credentials are needed.
// fetch is stubbed for the Google sign-in endpoint only.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "carbonshift-security-test-"));
process.env.CARBONSHIFT_DATA_DIR = tmpDir;
delete process.env.FIREBASE_API_KEY;
delete process.env.FIREBASE_PROJECT_ID;
delete process.env.BLOB_READ_WRITE_TOKEN;
delete process.env.ELECTRICITYMAPS_API_KEY;

const realFetch = globalThis.fetch;
const fetchCalls = [];
globalThis.fetch = async (url, opts) => {
  fetchCalls.push({ url: String(url), opts: opts || {} });
  return realFetch(url, opts);
};

const { newExternalId, isExternalId, isValidRoleArn, connectionStatus } =
  await import("../src/connections.mjs");
const {
  getConnections, saveAwsConnection, listMembers, inviteMember,
  setMemberRole, removeMember, googleSignIn, auditExportCsv,
  METHODOLOGY_VERSION,
} = await import("../src/api-security.mjs");
const { writeCollection } = await import("../src/store.mjs");

const UID = "user-security-1";
const GOOD_ARN = "arn:aws:iam::123456789012:role/CarbonShiftReadOnly";

// --- connections.mjs pure helpers -------------------------------------------

test("newExternalId is 32 hex chars and unique across calls", () => {
  const ids = new Set(Array.from({ length: 100 }, () => newExternalId()));
  assert.equal(ids.size, 100);
  for (const id of ids) assert.ok(isExternalId(id), id);
  assert.equal(isExternalId("not-hex"), false);
  assert.equal(isExternalId("a".repeat(31)), false);
  assert.equal(isExternalId("g".repeat(32)), false);
});

test("isValidRoleArn accepts a role ARN and rejects anything else", () => {
  assert.equal(isValidRoleArn(GOOD_ARN), true);
  assert.equal(isValidRoleArn("arn:aws:iam::123456789012:role/CarbonShiftReadOnly/path"), true);
  assert.equal(isValidRoleArn("arn:aws:iam::12345678901:role/X"), false); // 11 digits
  assert.equal(isValidRoleArn("arn:aws:iam::123456789012:user/Bob"), false);
  assert.equal(isValidRoleArn("arn:aws:s3:::my-bucket"), false);
  assert.equal(isValidRoleArn(""), false);
  assert.equal(isValidRoleArn(null), false);
});

test("connectionStatus with no doc is not-connected and Electricity Maps unconfigured", () => {
  const s = connectionStatus(null);
  assert.equal(s.aws.status, "not-connected");
  assert.equal(s.aws.roleArn, null);
  assert.equal(s.aws.externalId, null);
  assert.equal(s.aws.curDetected, false);
  assert.equal(s.electricityMaps.configured, false);
});

test("connectionStatus reports Electricity Maps configured iff the key is set", () => {
  process.env.ELECTRICITYMAPS_API_KEY = "fake-key-for-test";
  try {
    assert.equal(connectionStatus(null).electricityMaps.configured, true);
  } finally {
    delete process.env.ELECTRICITYMAPS_API_KEY;
  }
  assert.equal(connectionStatus(null).electricityMaps.configured, false);
});

// --- getConnections / saveAwsConnection -------------------------------------

test("getConnections starts not-connected; saveAwsConnection stores pending-verification, never connected", async () => {
  const before = await getConnections(UID);
  assert.equal(before.aws.status, "not-connected");

  const saved = await saveAwsConnection(UID, { roleArn: GOOD_ARN });
  assert.equal(saved.aws.status, "pending-verification");
  assert.equal(saved.aws.roleArn, GOOD_ARN);
  assert.ok(isExternalId(saved.aws.externalId));
  assert.equal(saved.aws.curDetected, false);
  assert.match(saved.aws.note, /will be verified when an AWS account is linked/);

  const again = await getConnections(UID);
  assert.equal(again.aws.status, "pending-verification");
  assert.equal(again.aws.externalId, saved.aws.externalId);
});

test("saveAwsConnection re-uses the existing externalId so the template is not re-deployed", async () => {
  const first = await saveAwsConnection(UID, { roleArn: GOOD_ARN });
  const second = await saveAwsConnection(UID, { roleArn: "arn:aws:iam::123456789012:role/CarbonShiftReadOnly2" });
  assert.equal(second.aws.externalId, first.aws.externalId);
  assert.equal(second.aws.roleArn, "arn:aws:iam::123456789012:role/CarbonShiftReadOnly2");
});

test("saveAwsConnection rejects invalid ARNs with 400", async () => {
  for (const bad of ["", "not-an-arn", "arn:aws:iam::123:role/X", "arn:aws:iam::123456789012:user/Bob", null, undefined]) {
    await assert.rejects(
      () => saveAwsConnection(UID, { roleArn: bad }),
      (e) => e.status === 400 && /Invalid RoleArn/.test(e.message),
    );
  }
});

// --- members ----------------------------------------------------------------

test("inviteMember stores status invited; duplicates and bad input rejected", async () => {
  const m = await inviteMember(UID, { email: "Ed@Example.com", role: "editor" });
  assert.equal(m.email, "ed@example.com");
  assert.equal(m.role, "editor");
  assert.equal(m.status, "invited");
  assert.ok(m.invitedAt);
  assert.equal(m.joinedAt, null);

  await assert.rejects(
    () => inviteMember(UID, { email: "ed@example.com", role: "viewer" }),
    (e) => e.status === 400 && /already a member/.test(e.message),
  );
  await assert.rejects(
    () => inviteMember(UID, { email: "not-an-email", role: "viewer" }),
    (e) => e.status === 400 && /valid email/.test(e.message),
  );
  await assert.rejects(
    () => inviteMember(UID, { email: "x@example.com", role: "superuser" }),
    (e) => e.status === 400 && /Invalid role/.test(e.message),
  );

  const list = await listMembers(UID);
  assert.equal(list.length, 1);
  assert.equal(list[0].email, "ed@example.com");
});

test("setMemberRole changes a role; the owner's role cannot be changed", async () => {
  await inviteMember(UID, { email: "boss@example.com", role: "owner" });
  await assert.rejects(
    () => setMemberRole(UID, "boss@example.com", "viewer"),
    (e) => e.status === 403 && /owner's role cannot be changed/.test(e.message),
  );
  const changed = await setMemberRole(UID, "ed@example.com", "admin");
  assert.equal(changed.role, "admin");
  await assert.rejects(
    () => setMemberRole(UID, "ghost@example.com", "viewer"),
    (e) => e.status === 404,
  );
  await assert.rejects(
    () => setMemberRole(UID, "ed@example.com", "nobody"),
    (e) => e.status === 400,
  );
});

test("removeMember removes a member but the owner cannot be removed", async () => {
  await assert.rejects(
    () => removeMember(UID, "boss@example.com"),
    (e) => e.status === 403 && /owner cannot be removed/.test(e.message),
  );
  const out = await removeMember(UID, "ed@example.com");
  assert.equal(out.removed, "ed@example.com");
  await assert.rejects(
    () => removeMember(UID, "ed@example.com"),
    (e) => e.status === 404,
  );
  const remaining = await listMembers(UID);
  assert.deepEqual(remaining.map((m) => m.email), ["boss@example.com"]);
});

// --- googleSignIn -----------------------------------------------------------

test("googleSignIn throws a clear error without FIREBASE_API_KEY", async () => {
  delete process.env.FIREBASE_API_KEY;
  await assert.rejects(
    () => googleSignIn("fake-google-id-token"),
    (e) => e.status === 503 && /FIREBASE_API_KEY is not set/.test(e.message),
  );
});

test("googleSignIn exchanges the token via Identity Toolkit signInWithIdp", async () => {
  process.env.FIREBASE_API_KEY = "fake-firebase-key";
  globalThis.fetch = async (url, opts) => {
    fetchCalls.push({ url: String(url), opts: opts || {} });
    assert.match(String(url), /identitytoolkit\.googleapis\.com\/v1\/accounts:signInWithIdp\?key=fake-firebase-key/);
    const body = JSON.parse(opts.body);
    assert.match(body.postBody, /providerId=google\.com/);
    assert.equal(body.returnSecureToken, true);
    return {
      ok: true,
      status: 200,
      json: async () => ({
        localId: "fb-uid-1", idToken: "fb-id-token", refreshToken: "fb-refresh",
        expiresIn: "3600", email: "user@example.com", emailVerified: "true",
      }),
    };
  };
  try {
    const cred = await googleSignIn("google-id-token-abc");
    assert.equal(cred.uid, "fb-uid-1");
    assert.equal(cred.email, "user@example.com");
    assert.equal(cred.provider, "google.com");
    assert.equal(cred.emailVerified, true);
  } finally {
    globalThis.fetch = async (url, opts) => {
      fetchCalls.push({ url: String(url), opts: opts || {} });
      return realFetch(url, opts);
    };
    delete process.env.FIREBASE_API_KEY;
  }
});

test("googleSignIn surfaces an invalid Google token as 401", async () => {
  process.env.FIREBASE_API_KEY = "fake-firebase-key";
  globalThis.fetch = async () => ({
    ok: false,
    status: 400,
    json: async () => ({ error: { message: "INVALID_ID_TOKEN : Token invalid" } }),
  });
  try {
    await assert.rejects(
      () => googleSignIn("bad-token"),
      (e) => e.status === 401 && /could not be verified/.test(e.message),
    );
  } finally {
    globalThis.fetch = async (url, opts) => {
      fetchCalls.push({ url: String(url), opts: opts || {} });
      return realFetch(url, opts);
    };
    delete process.env.FIREBASE_API_KEY;
  }
});

// --- auditExportCsv ---------------------------------------------------------

test("auditExportCsv has the methodology header, column row and one row per entry, oldest first", async () => {
  await writeCollection("audit", {
    au2: { userId: UID, userEmail: "a@example.com", action: "scheduled", workloadId: "w1", workloadName: "ETL", detail: "Scheduled ETL", ip: "1.2.3.4", at: "2026-12-29T10:00:00.000Z" },
    au1: { userId: UID, userEmail: "a@example.com", action: "created", workloadId: "w1", workloadName: "ETL", detail: "Created ETL", ip: "1.2.3.4", at: "2026-12-29T09:00:00.000Z" },
    au3: { userId: "someone-else", userEmail: "b@example.com", action: "created", workloadId: "w9", workloadName: "Other", detail: "Not mine", ip: "5.6.7.8", at: "2026-12-29T09:30:00.000Z" },
  });
  const csv = await auditExportCsv(UID);
  const lines = csv.trimEnd().split("\n");
  assert.match(lines[0], new RegExp(`methodology version ${METHODOLOGY_VERSION.replace(/\./g, "\\.")}`));
  assert.match(lines[1], /Exported at /);
  assert.equal(lines[2], "actor,action,resource,diff,ip,time");
  assert.equal(lines.length, 5); // 2 header lines + column row + 2 entries
  assert.match(lines[3], /^a@example\.com,created,ETL,Created ETL,1\.2\.3\.4,2026-12-29T09:00:00\.000Z$/);
  assert.match(lines[4], /^a@example\.com,scheduled,ETL,Scheduled ETL,1\.2\.3\.4,2026-12-29T10:00:00\.000Z$/);
  assert.ok(!csv.includes("someone-else") && !csv.includes("Not mine"));
});

test("auditExportCsv quotes fields containing commas", async () => {
  await writeCollection("audit", {
    au1: { userId: UID, userEmail: "a@example.com", action: "created", workloadId: "w1", workloadName: "ETL, nightly", detail: 'Said "hi", then left', ip: "1.2.3.4", at: "2026-12-29T09:00:00.000Z" },
  });
  const csv = await auditExportCsv(UID);
  assert.ok(csv.includes('"ETL, nightly"'), csv);
  assert.ok(csv.includes('"Said ""hi"", then left"'), csv);
});

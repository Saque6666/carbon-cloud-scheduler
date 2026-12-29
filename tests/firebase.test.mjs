// Tests for the Firebase adapter's pure parts — no live credentials needed.
// The live Firebase path (signup/login/schedule against project
// carbonshift-edc4b) is covered by the live test against the deployment;
// these tests pin the encoding, token-expiry parsing and error mapping so a
// refactor cannot silently break them.
import test from "node:test";
import assert from "node:assert/strict";
import {
  firebaseEnabled, encodeValue, decodeValue, encodeFields, decodeFields,
  idTokenExpiry,
} from "../src/firebase.mjs";

test("firebase is disabled without env vars", () => {
  delete process.env.FIREBASE_API_KEY;
  delete process.env.FIREBASE_PROJECT_ID;
  assert.equal(firebaseEnabled(), false);
});

test("Firestore value encoding round-trips nested data", () => {
  const original = {
    name: "Nightly backup",
    durationHours: 3,
    computeUnits: 2,
    cost: 0.1234,
    example: true,
    notes: null,
    tags: ["backup", "nightly"],
    window: { region: "eu-west-2", startISO: "2027-01-05T19:00:00.000Z", greenScore: 73 },
    nested: { list: [{ a: 1 }, { b: "x" }] },
    big: 1000,
  };
  const decoded = decodeFields(encodeFields(original));
  assert.deepEqual(decoded, original);
});

test("Firestore encoding types are the REST types", () => {
  assert.deepEqual(encodeValue("x"), { stringValue: "x" });
  assert.deepEqual(encodeValue(7), { integerValue: "7" });
  assert.deepEqual(encodeValue(1.5), { doubleValue: 1.5 });
  assert.deepEqual(encodeValue(true), { booleanValue: true });
  assert.deepEqual(encodeValue(null), { nullValue: null });
  assert.deepEqual(encodeValue([1, "a"]), {
    arrayValue: { values: [{ integerValue: "1" }, { stringValue: "a" }] },
  });
  assert.deepEqual(encodeValue({ a: 1 }), { mapValue: { fields: { a: { integerValue: "1" } } } });
});

test("ID token expiry parses the exp claim; garbage returns 0", () => {
  const payload = Buffer.from(JSON.stringify({ exp: 1799000000, sub: "abc" })).toString("base64url");
  assert.equal(idTokenExpiry(`header.${payload}.sig`), 1799000000);
  assert.equal(idTokenExpiry("not-a-token"), 0);
  assert.equal(idTokenExpiry(""), 0);
});

test("workload records survive a Firestore encode/decode round-trip", () => {
  const workload = {
    id: "wl_test",
    userId: "u_test",
    name: "ML model training run",
    type: "ml-training",
    class: "deferrable",
    durationHours: 6,
    deadline: "2027-01-06T19:00:00.000Z",
    computeUnits: 1,
    instanceType: "g4dn.xlarge",
    vcpus: 4,
    regionPreference: "any",
    notes: "Train the weekly model",
    example: true,
    status: "scheduled",
    scheduledWindow: { region: "eu-west-2", startISO: "2027-01-05T12:00:00.000Z", endISO: "2027-01-05T18:00:00.000Z" },
    greenScore: 100,
    costScore: 100,
    carbonScore: 100,
    costNow: 0.3,
    co2NowG: 240,
    costScheduled: 0.3,
    co2ScheduledG: 120,
    moneySaved: 0,
    co2AvoidedG: 120,
    baselineRegion: "eu-west-2",
    createdAt: "2026-12-29T00:00:00.000Z",
    history: [{ at: "2026-12-29T00:00:00.000Z", action: "scheduled", detail: "Scheduled in London" }],
  };
  assert.deepEqual(decodeFields(encodeFields(workload)), workload);
});

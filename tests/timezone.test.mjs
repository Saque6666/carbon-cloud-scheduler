// Timezone tests: scheduling correctness for users around the world.
// The engine is UTC-based, so these pin the wall-time <-> UTC conversion
// the UI and the API rely on: midnight-crossing deadlines, DST spring
// forward (gap) and fall back (overlap), southern-hemisphere DST, and
// no-DST zones. If any of these fail, a user in that country sees the wrong
// window for their deadline.
import test from "node:test";
import assert from "node:assert/strict";
import {
  parseWallTimeInZone, formatInZone, tzOffsetMinutes, offsetLabel,
  wallTimeInputValue,
} from "../src/timezone.mjs";

// India (Asia/Kolkata, UTC+5:30, no DST): a deadline at 00:30 IST is the
// previous day 19:00 UTC — a midnight-crossing deadline.
test("India: midnight-crossing deadline converts to the previous UTC day", () => {
  const utc = parseWallTimeInZone("2027-01-06T00:30", "Asia/Kolkata");
  assert.equal(utc.toISOString(), "2027-01-05T19:00:00.000Z");
  assert.equal(tzOffsetMinutes("Asia/Kolkata", utc), 330);
  assert.equal(offsetLabel("Asia/Kolkata", utc), "UTC+05:30");
  assert.match(formatInZone(utc, "Asia/Kolkata"), /6 Jan 2027, 00:30/);
});

// UK (Europe/London): GMT in January, BST (UTC+1) in July.
test("UK: GMT in winter, BST in summer", () => {
  assert.equal(parseWallTimeInZone("2027-01-15T12:00", "Europe/London").toISOString(), "2027-01-15T12:00:00.000Z");
  assert.equal(parseWallTimeInZone("2027-07-15T12:00", "Europe/London").toISOString(), "2027-07-15T11:00:00.000Z");
  assert.equal(tzOffsetMinutes("Europe/London", new Date("2027-01-15T12:00:00Z")), 0);
  assert.equal(tzOffsetMinutes("Europe/London", new Date("2027-07-15T12:00:00Z")), 60);
});

// US East (America/New_York): DST 2026 starts Sun 8 Mar 02:00 -> 03:00,
// ends Sun 1 Nov 02:00 -> 01:00.
test("US East: spring-forward gap resolves past the gap", () => {
  // 02:30 never occurs on 2026-03-08; it resolves to 03:30 EDT (07:30 UTC).
  const utc = parseWallTimeInZone("2026-03-08T02:30", "America/New_York");
  assert.equal(utc.toISOString(), "2026-03-08T07:30:00.000Z");
  assert.equal(tzOffsetMinutes("America/New_York", new Date("2026-03-07T12:00:00Z")), -300);
  assert.equal(tzOffsetMinutes("America/New_York", new Date("2026-03-09T12:00:00Z")), -240);
});

test("US East: fall-back overlap resolves to the first occurrence", () => {
  // 01:30 occurs twice on 2026-11-01; first is EDT (UTC-4) -> 05:30 UTC.
  const utc = parseWallTimeInZone("2026-11-01T01:30", "America/New_York");
  assert.equal(utc.toISOString(), "2026-11-01T05:30:00.000Z");
  assert.equal(tzOffsetMinutes("America/New_York", new Date("2026-11-02T12:00:00Z")), -300);
});

test("US East: a deadline crossing midnight local time", () => {
  // 00:15 EST on 2027-01-06 is 05:15 UTC the same day.
  assert.equal(parseWallTimeInZone("2027-01-06T00:15", "America/New_York").toISOString(), "2027-01-06T05:15:00.000Z");
});

// US West (America/Los_Angeles): UTC-8 winter, UTC-7 summer.
test("US West: PST in winter, PDT in summer", () => {
  assert.equal(parseWallTimeInZone("2027-01-15T09:00", "America/Los_Angeles").toISOString(), "2027-01-15T17:00:00.000Z");
  assert.equal(parseWallTimeInZone("2027-07-15T09:00", "America/Los_Angeles").toISOString(), "2027-07-15T16:00:00.000Z");
});

// Singapore (Asia/Singapore, UTC+8, no DST).
test("Singapore: fixed UTC+8, no DST", () => {
  assert.equal(parseWallTimeInZone("2027-01-06T08:00", "Asia/Singapore").toISOString(), "2027-01-06T00:00:00.000Z");
  assert.equal(parseWallTimeInZone("2027-07-06T08:00", "Asia/Singapore").toISOString(), "2027-07-06T00:00:00.000Z");
  assert.equal(tzOffsetMinutes("Asia/Singapore", new Date()), 480);
});

// Germany (Europe/Berlin): CET (UTC+1) winter, CEST (UTC+2) summer.
test("Germany: CET in winter, CEST in summer", () => {
  assert.equal(parseWallTimeInZone("2027-01-15T12:00", "Europe/Berlin").toISOString(), "2027-01-15T11:00:00.000Z");
  assert.equal(parseWallTimeInZone("2027-07-15T12:00", "Europe/Berlin").toISOString(), "2027-07-15T10:00:00.000Z");
});

// Australia (Australia/Sydney): southern hemisphere — DST in January
// (AEDT, UTC+11), standard time in July (AEST, UTC+10).
test("Australia: AEDT in January, AEST in July (southern hemisphere)", () => {
  assert.equal(parseWallTimeInZone("2027-01-15T12:00", "Australia/Sydney").toISOString(), "2027-01-15T01:00:00.000Z");
  assert.equal(parseWallTimeInZone("2027-07-15T12:00", "Australia/Sydney").toISOString(), "2027-07-15T02:00:00.000Z");
  assert.equal(tzOffsetMinutes("Australia/Sydney", new Date("2027-01-15T12:00:00Z")), 660);
  assert.equal(tzOffsetMinutes("Australia/Sydney", new Date("2027-07-15T12:00:00Z")), 600);
});

test("wallTimeInputValue gives the datetime-local value in the user's zone", () => {
  // 19:00 UTC on 5 Jan is 00:30 IST on 6 Jan — the input shows the user's wall time.
  assert.equal(wallTimeInputValue(new Date("2027-01-05T19:00:00.000Z"), "Asia/Kolkata"), "2027-01-06T00:30");
  assert.equal(wallTimeInputValue(new Date("2027-01-05T19:00:00.000Z"), "America/New_York"), "2027-01-05T14:00");
  assert.equal(wallTimeInputValue(new Date("2027-01-05T19:00:00.000Z"), "Australia/Sydney"), "2027-01-06T06:00");
});

// Round-trip: format a UTC instant in a zone, parse it back, get the same instant.
test("round-trip: format then parse returns the same instant in every test zone", () => {
  const zones = ["Asia/Kolkata", "Europe/London", "America/New_York", "America/Los_Angeles", "Asia/Singapore", "Europe/Berlin", "Australia/Sydney"];
  for (const zone of zones) {
    const utc = new Date("2027-01-05T19:00:00.000Z");
    const text = formatInZone(utc, zone, { withZone: false }); // "5 Jan 2027, 19:00" style
    const m = text.match(/(\d+) (\w+) (\d+), (\d+):(\d+)/);
    assert.ok(m, `${zone}: ${text}`);
    const months = { Jan: 1, Feb: 2, Mar: 3, Apr: 4, May: 5, Jun: 6, Jul: 7, Aug: 8, Sep: 9, Oct: 10, Nov: 11, Dec: 12 };
    const wall = `${m[3]}-${String(months[m[2]]).padStart(2, "0")}-${String(m[1]).padStart(2, "0")}T${m[4]}:${m[5]}`;
    assert.equal(parseWallTimeInZone(wall, zone).toISOString(), utc.toISOString(), zone);
  }
});

// CarbonShift timezone helpers — pure functions, no I/O.
// The engine works in UTC; these convert between a user's wall time (in
// their IANA timezone) and UTC instants, and format instants for display.
//
// DST behaviour (documented, deterministic):
// - A wall time inside the spring-forward gap (e.g. 02:30 on 2026-03-08 in
//   America/New_York, which never occurs) resolves to the first valid time
//   after the gap (03:30 EDT). The user is never silently given a different
//   hour than they typed without the gap being the cause.
// - A wall time inside the fall-back overlap (e.g. 01:30 on 2026-11-01 in
//   America/New_York, which occurs twice) resolves to the FIRST occurrence
//   (EDT, UTC-4). The UI shows the resolved time with its offset, so the
//   choice is visible.
// The same algorithm is mirrored in public/app.js (classic script, cannot
// import this module) — keep the two in sync.

// Offset of a timezone at a given instant, in minutes, using Intl.
export function tzOffsetMinutes(timeZone, date) {
  const dtf = new Intl.DateTimeFormat("en-US", {
    timeZone, hour12: false,
    year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit",
  });
  const parts = dtf.formatToParts(date);
  const get = (t) => Number(parts.find((p) => p.type === t).value);
  // formatToParts can return hour "24" for midnight; normalise it.
  let hour = get("hour");
  if (hour === 24) hour = 0;
  const asUTC = Date.UTC(get("year"), get("month") - 1, get("day"), hour, get("minute"), get("second"));
  return Math.round((asUTC - date.getTime()) / 60000);
}

// Wall-clock fields of an instant in a timezone.
function wallParts(timeZone, date) {
  const dtf = new Intl.DateTimeFormat("en-US", {
    timeZone, hour12: false,
    year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit",
  });
  const parts = dtf.formatToParts(date);
  const get = (t) => Number(parts.find((p) => p.type === t).value);
  let hour = get("hour");
  if (hour === 24) hour = 0;
  return { y: get("year"), mo: get("month"), d: get("day"), h: hour, mi: get("minute"), s: get("second") };
}

// Parse a wall time ("2027-01-05T19:00" or "2027-01-05T19:00:00") in a
// timezone into the UTC instant it denotes. Returns a Date (UTC).
// Gap handling: a wall time inside the spring-forward gap does not exist.
// The two-pass iteration oscillates across the gap, so the result is
// verified by formatting it back: if the formatted wall time is earlier
// than the input, the input fell in the gap and the guess is advanced by
// the shortfall (typically 60 minutes) to the first valid time after it.
export function parseWallTimeInZone(wallTime, timeZone) {
  const m = String(wallTime).match(/^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?/);
  if (!m) throw new Error(`Invalid wall time: ${wallTime}`);
  const [, y, mo, d, h, mi, s] = m.map(Number);
  const naive = Date.UTC(y, mo - 1, d, h, mi, s || 0);
  let guess = new Date(naive - tzOffsetMinutes(timeZone, new Date(naive)) * 60000);
  guess = new Date(naive - tzOffsetMinutes(timeZone, guess) * 60000);
  const back = wallParts(timeZone, guess);
  const backAsUTC = Date.UTC(back.y, back.mo - 1, back.d, back.h, back.mi, back.s);
  const shortfallMin = Math.round((naive - backAsUTC) / 60000);
  if (shortfallMin > 0 && shortfallMin <= 180) {
    guess = new Date(guess.getTime() + shortfallMin * 60000);
  }
  return guess;
}

// Format a UTC instant in a timezone: "5 Jan 2027, 19:00 (IST)".
export function formatInZone(date, timeZone, { withZone = true } = {}) {
  const d = date instanceof Date ? date : new Date(date);
  const datePart = new Intl.DateTimeFormat("en-GB", {
    timeZone, day: "numeric", month: "short", year: "numeric",
  }).format(d);
  const timePart = new Intl.DateTimeFormat("en-GB", {
    timeZone, hour: "2-digit", minute: "2-digit", hour12: false,
  }).format(d);
  if (!withZone) return `${datePart}, ${timePart}`;
  const zonePart = new Intl.DateTimeFormat("en-US", {
    timeZone, timeZoneName: "short",
  }).formatToParts(d).find((p) => p.type === "timeZoneName")?.value || "";
  return `${datePart}, ${timePart}${zonePart ? ` (${zonePart})` : ""}`;
}

// Short offset label for a zone at an instant, e.g. "UTC+05:30".
export function offsetLabel(timeZone, date = new Date()) {
  const off = tzOffsetMinutes(timeZone, date);
  const sign = off >= 0 ? "+" : "-";
  const abs = Math.abs(off);
  const hh = String(Math.floor(abs / 60)).padStart(2, "0");
  const mm = String(abs % 60).padStart(2, "0");
  return `UTC${sign}${hh}:${mm}`;
}

// Wall time of an instant in a timezone, as a datetime-local value
// ("2027-01-05T19:00") — for pre-filling deadline inputs in the user's zone.
export function wallTimeInputValue(date, timeZone) {
  const p = wallParts(timeZone, date instanceof Date ? date : new Date(date));
  const pad = (n) => String(n).padStart(2, "0");
  return `${p.y}-${pad(p.mo)}-${pad(p.d)}T${pad(p.h)}:${pad(p.mi)}`;
}

// Curated timezone list for the profile select: the seven tested zones first,
// then the other major zones users live in.
export const TIMEZONES = [
  "Asia/Kolkata",
  "Europe/London",
  "America/New_York",
  "America/Los_Angeles",
  "Asia/Singapore",
  "Europe/Berlin",
  "Australia/Sydney",
  "America/Chicago",
  "America/Denver",
  "America/Sao_Paulo",
  "Europe/Paris",
  "Europe/Madrid",
  "Africa/Cairo",
  "Africa/Lagos",
  "Asia/Dubai",
  "Asia/Tokyo",
  "Asia/Seoul",
  "Asia/Shanghai",
  "Asia/Jakarta",
  "Pacific/Auckland",
  "UTC",
];

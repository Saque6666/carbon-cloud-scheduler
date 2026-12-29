// CarbonShift auth: scrypt password hashing + HttpOnly session cookies.
// Sessions are 30 days, stored server-side in the "sessions" collection
// ({ tokenHash: { userId, createdAt, expiresAt, ... } }) so logout and
// delete-account invalidate them everywhere. In Firebase mode the session
// record also carries the Firebase ID + refresh tokens (see store.mjs).

import crypto from "node:crypto";

const SESSION_DAYS = 30;
const SESSION_MS = SESSION_DAYS * 24 * 3600_000;

export function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(password, salt, 64);
  return `scrypt:${salt.toString("hex")}:${hash.toString("hex")}`;
}

export function verifyPassword(password, stored) {
  try {
    const [, saltHex, hashHex] = stored.split(":");
    const hash = crypto.scryptSync(password, Buffer.from(saltHex, "hex"), 64);
    return crypto.timingSafeEqual(hash, Buffer.from(hashHex, "hex"));
  } catch {
    return false;
  }
}

export function newSessionToken() {
  return crypto.randomBytes(32).toString("hex");
}

export function hashToken(token) {
  return crypto.createHash("sha256").update(token).digest("hex");
}

export function sessionExpiry() {
  return new Date(Date.now() + SESSION_MS).toISOString();
}

export function sessionCookie(token) {
  const secure = process.env.NODE_ENV === "production" ? "; Secure" : "";
  return `cs_session=${token}; HttpOnly; Path=/; Max-Age=${SESSION_DAYS * 24 * 3600}; SameSite=Lax${secure}`;
}

export function clearSessionCookie() {
  return "cs_session=; HttpOnly; Path=/; Max-Age=0; SameSite=Lax";
}

export function parseCookies(req) {
  const header = req.headers.cookie || "";
  const out = {};
  for (const part of header.split(";")) {
    const [k, ...rest] = part.trim().split("=");
    if (k) out[k] = decodeURIComponent(rest.join("="));
  }
  return out;
}

export function newId(prefix = "id") {
  return `${prefix}_${crypto.randomBytes(12).toString("hex")}`;
}

export function isValidEmail(email) {
  return typeof email === "string" && /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email.trim());
}

// Enterprise password policy: at least 12 characters, with an uppercase
// letter, a lowercase letter and a number. Returns an error string or null.
export function validatePassword(pw) {
  if (typeof pw !== "string" || pw.length < 12) return "Password must be at least 12 characters";
  if (!/[A-Z]/.test(pw)) return "Password must include an uppercase letter";
  if (!/[a-z]/.test(pw)) return "Password must include a lowercase letter";
  if (!/[0-9]/.test(pw)) return "Password must include a number";
  return null;
}

// CarbonShift Firebase backend — zero-dependency REST client.
// Uses the Firebase Auth REST API (Identity Toolkit) and the Cloud
// Firestore REST API. No SDK, no service account: the server acts with the
// user's own Firebase ID token, so Firestore security rules (firestore.rules)
// enforce per-user isolation — the server cannot read another user's data
// even if it tried. Tokens are obtained directly from Google over TLS; the
// server never trusts client-supplied claims (emailVerified is re-fetched
// from accounts:lookup on every login).
//
// Env vars (Vercel project settings; never in the repo):
//   FIREBASE_API_KEY     — web API key for project carbonshift-edc4b
//   FIREBASE_PROJECT_ID  — carbonshift-edc4b
// When either is missing, the app runs on the fallback backend (scrypt auth
// + Blob/local store) and firebaseEnabled() is false.

const ITK_BASE = "https://identitytoolkit.googleapis.com/v1";
const SECURETOKEN_BASE = "https://securetoken.googleapis.com/v1";
const FIRESTORE_BASE = "https://firestore.googleapis.com/v1";

export function firebaseEnabled() {
  return Boolean(process.env.FIREBASE_API_KEY && process.env.FIREBASE_PROJECT_ID);
}

function cfg() {
  return { apiKey: process.env.FIREBASE_API_KEY, projectId: process.env.FIREBASE_PROJECT_ID };
}

function firebaseErrorMessage(json, fallback) {
  const msg = json?.error?.message || "";
  const code = String(msg).split(" : ")[0];
  const map = {
    EMAIL_EXISTS: "An account with this email already exists. Try logging in instead.",
    OPERATION_NOT_ALLOWED: "Email/password sign-in is not enabled for this project.",
    TOO_MANY_ATTEMPTS_TRY_LATER: "Too many attempts. Try again later.",
    EMAIL_NOT_FOUND: "Incorrect email or password.",
    INVALID_PASSWORD: "Incorrect email or password.",
    INVALID_LOGIN_CREDENTIALS: "Incorrect email or password.",
    USER_DISABLED: "This account has been disabled.",
    WEAK_PASSWORD: "Password should be at least 6 characters.",
    INVALID_EMAIL: "Enter a valid email address.",
    INVALID_ID_TOKEN: "Your session expired. Log in again.",
    CREDENTIAL_TOO_OLD_LOGIN_AGAIN: "Your session expired. Log in again.",
    USER_NOT_FOUND: "Account not found.",
  };
  return map[code] || `${fallback}: ${msg || "unknown error"}`;
}

async function fbJson(url, body, { idToken = null } = {}) {
  const res = await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json",
      ...(idToken ? { Authorization: `Bearer ${idToken}` } : {}),
    },
    body: JSON.stringify(body),
  });
  const json = await res.json().catch(() => ({}));
  return { ok: res.ok, status: res.status, json };
}

// --- Firebase Auth (Identity Toolkit REST) ----------------------------------

export async function fbSignUp(email, password) {
  const { apiKey } = cfg();
  const { ok, json } = await fbJson(`${ITK_BASE}/accounts:signUp?key=${apiKey}`, {
    email, password, returnSecureToken: true,
  });
  if (!ok) throw Object.assign(new Error(firebaseErrorMessage(json, "Sign-up failed")), { status: 400 });
  return { uid: json.localId, idToken: json.idToken, refreshToken: json.refreshToken, expiresIn: Number(json.expiresIn || 3600) };
}

export async function fbSignIn(email, password) {
  const { apiKey } = cfg();
  const { ok, json } = await fbJson(`${ITK_BASE}/accounts:signInWithPassword?key=${apiKey}`, {
    email, password, returnSecureToken: true,
  });
  if (!ok) throw Object.assign(new Error(firebaseErrorMessage(json, "Login failed")), { status: 401 });
  return { uid: json.localId, idToken: json.idToken, refreshToken: json.refreshToken, expiresIn: Number(json.expiresIn || 3600) };
}

export async function fbLookup(idToken) {
  const { apiKey } = cfg();
  const { ok, json } = await fbJson(`${ITK_BASE}/accounts:lookup?key=${apiKey}`, { idToken });
  if (!ok) throw Object.assign(new Error(firebaseErrorMessage(json, "Could not load account")), { status: 401 });
  const u = (json.users || [])[0] || {};
  return { uid: u.localId, email: u.email, emailVerified: Boolean(u.emailVerified), disabled: Boolean(u.disabled) };
}

export async function fbSendVerification(idToken) {
  const { apiKey } = cfg();
  const { ok, json } = await fbJson(`${ITK_BASE}/accounts:sendOobCode?key=${apiKey}`, {
    requestType: "VERIFY_EMAIL", idToken,
  });
  if (!ok) throw Object.assign(new Error(firebaseErrorMessage(json, "Could not send verification email")), { status: 400 });
  return { ok: true };
}

// Send the password-reset email (Firebase's sendPasswordResetEmail, via
// the Identity Toolkit REST API). The email links to Firebase's hosted
// reset page, where the user chooses a new password — no new password is
// ever sent through this server. An unknown email is NOT an error for the
// caller: the reset request always gets the same generic answer, so the
// endpoint cannot be used to enumerate accounts. Only genuine failures
// (rate limiting, Firebase errors) throw.
export async function fbSendPasswordReset(email) {
  const { apiKey } = cfg();
  const { ok, json } = await fbJson(`${ITK_BASE}/accounts:sendOobCode?key=${apiKey}`, {
    requestType: "PASSWORD_RESET", email,
  });
  if (!ok) {
    const code = String(json?.error?.message || "").split(" : ")[0];
    if (code === "EMAIL_NOT_FOUND") return { ok: true, unknownEmail: true };
    if (code === "TOO_MANY_ATTEMPTS_TRY_LATER") {
      throw Object.assign(new Error("Too many reset requests. Try again later."), { status: 429 });
    }
    throw Object.assign(new Error(firebaseErrorMessage(json, "Could not send password-reset email")), { status: 400 });
  }
  return { ok: true };
}

export async function fbChangePassword(idToken, newPassword) {
  const { apiKey } = cfg();
  const { ok, json } = await fbJson(`${ITK_BASE}/accounts:update?key=${apiKey}`, {
    idToken, password: newPassword, returnSecureToken: true,
  });
  if (!ok) throw Object.assign(new Error(firebaseErrorMessage(json, "Password change failed")), { status: 400 });
  return { uid: json.localId, idToken: json.idToken, refreshToken: json.refreshToken, expiresIn: Number(json.expiresIn || 3600) };
}

export async function fbDeleteAccount(idToken) {
  const { apiKey } = cfg();
  const { ok, json } = await fbJson(`${ITK_BASE}/accounts:delete?key=${apiKey}`, { idToken });
  if (!ok) throw Object.assign(new Error(firebaseErrorMessage(json, "Account deletion failed")), { status: 400 });
  return { ok: true };
}

export async function fbRefreshToken(refreshToken) {
  const { apiKey } = cfg();
  const res = await fetch(`${SECURETOKEN_BASE}/token?key=${apiKey}`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: refreshToken }),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(firebaseErrorMessage(json, "Session refresh failed")), { status: 401 });
  return { idToken: json.id_token, refreshToken: json.refresh_token, expiresIn: Number(json.expires_in || 3600), uid: json.user_id };
}

// Expiry (seconds since epoch) of an ID token, decoded without trusting it:
// used only to decide when to refresh. Authenticity is enforced by Google's
// endpoints and by Firestore rules, never by this parse.
export function idTokenExpiry(idToken) {
  try {
    const payload = JSON.parse(Buffer.from(String(idToken).split(".")[1], "base64url").toString("utf8"));
    return typeof payload.exp === "number" ? payload.exp : 0;
  } catch {
    return 0;
  }
}

// --- Firestore REST ----------------------------------------------------------
// Documents are addressed as paths relative to
// projects/{projectId}/databases/(default)/documents.
// Layout (see firestore.rules — rules enforce uid ownership):
//   users/{uid}                    profile {id,name,email,defaultRegion,createdAt,seeded,emailVerified}
//   users/{uid}/store/workloads    {items: {workloadId: workload}}
//   users/{uid}/store/budgets      {moneyBudgetUsd, carbonBudgetKg}
//   users/{uid}/store/alerts       {items: {alertId: alert}}
//   users/{uid}/store/org          {companyName, department}
//   users/{uid}/store/audit        {items: {entryId: entry}}
//   messages/{messageId}           {name, email, message, createdAt} (public create only)

export function encodeValue(v) {
  if (v === null || v === undefined) return { nullValue: null };
  if (typeof v === "string") return { stringValue: v };
  if (typeof v === "boolean") return { booleanValue: v };
  if (typeof v === "number") {
    return Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v };
  }
  if (Array.isArray(v)) return { arrayValue: { values: v.map(encodeValue) } };
  if (typeof v === "object") {
    const fields = {};
    for (const [k, val] of Object.entries(v)) fields[k] = encodeValue(val);
    return { mapValue: { fields } };
  }
  return { stringValue: String(v) };
}

export function decodeValue(v) {
  if (!v || typeof v !== "object") return null;
  if ("nullValue" in v) return null;
  if ("stringValue" in v) return v.stringValue;
  if ("booleanValue" in v) return v.booleanValue;
  if ("integerValue" in v) return Number(v.integerValue);
  if ("doubleValue" in v) return v.doubleValue;
  if ("timestampValue" in v) return v.timestampValue;
  if ("arrayValue" in v) return (v.arrayValue.values || []).map(decodeValue);
  if ("mapValue" in v) {
    const out = {};
    for (const [k, val] of Object.entries(v.mapValue.fields || {})) out[k] = decodeValue(val);
    return out;
  }
  return null;
}

export function encodeFields(obj) {
  const fields = {};
  for (const [k, v] of Object.entries(obj || {})) fields[k] = encodeValue(v);
  return fields;
}

export function decodeFields(fields) {
  const out = {};
  for (const [k, v] of Object.entries(fields || {})) out[k] = decodeValue(v);
  return out;
}

function firestoreUrl(path) {
  const { projectId } = cfg();
  return `${FIRESTORE_BASE}/projects/${projectId}/databases/(default)/documents/${path}`;
}

async function fsFetch(url, { method = "GET", idToken = null, body } = {}) {
  const res = await fetch(url, {
    method,
    headers: {
      Accept: "application/json",
      ...(idToken ? { Authorization: `Bearer ${idToken}` } : {}),
      ...(body ? { "Content-Type": "application/json" } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = await res.json().catch(() => ({}));
  return { ok: res.ok, status: res.status, json };
}

export async function fsGetDoc(idToken, path) {
  const { ok, status, json } = await fsFetch(firestoreUrl(path), { idToken });
  if (!ok) {
    if (status === 404) return null;
    throw Object.assign(new Error(`Firestore read failed (${status}): ${json?.error?.message || "unknown error"}`), { status: 500 });
  }
  return decodeFields(json.fields);
}

export async function fsSetDoc(idToken, path, fieldsObj) {
  const fields = encodeFields(fieldsObj);
  const keys = Object.keys(fieldsObj || {});
  const mask = keys.map((k) => `updateMask.fieldPaths=${encodeURIComponent(k)}`).join("&");
  const url = `${firestoreUrl(path)}${mask ? `?${mask}` : ""}`;
  const patched = await fsFetch(url, { method: "PATCH", idToken, body: { fields } });
  if (patched.ok) return decodeFields(patched.json.fields);
  if (patched.status === 404) {
    // Document does not exist yet — create it.
    const slash = path.lastIndexOf("/");
    const parent = path.slice(0, slash);
    const docId = path.slice(slash + 1);
    const created = await fsFetch(`${firestoreUrl(parent)}?documentId=${encodeURIComponent(docId)}`, {
      method: "POST", idToken, body: { fields },
    });
    if (!created.ok) throw Object.assign(new Error(`Firestore create failed (${created.status}): ${created.json?.error?.message || "unknown error"}`), { status: 500 });
    return decodeFields(created.json.fields);
  }
  throw Object.assign(new Error(`Firestore write failed (${patched.status}): ${patched.json?.error?.message || "unknown error"}`), { status: 500 });
}

export async function fsDeleteDoc(idToken, path) {
  const { ok, status, json } = await fsFetch(firestoreUrl(path), { method: "DELETE", idToken });
  if (!ok && status !== 404) throw Object.assign(new Error(`Firestore delete failed (${status}): ${json?.error?.message || "unknown error"}`), { status: 500 });
  return { ok: true };
}

// Public create (no ID token): contact messages. Allowed by firestore.rules
// (create-only, no read). Used by the contact form.
export async function fsCreatePublicDoc(collection, docId, fieldsObj) {
  const created = await fsFetch(`${firestoreUrl(collection)}?documentId=${encodeURIComponent(docId)}`, {
    method: "POST", body: { fields: encodeFields(fieldsObj) },
  });
  if (!created.ok) throw Object.assign(new Error(`Firestore create failed (${created.status}): ${created.json?.error?.message || "unknown error"}`), { status: 500 });
  return decodeFields(created.json.fields);
}

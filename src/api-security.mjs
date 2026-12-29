// CarbonShift security API handlers — read-only onboarding (M9) and
// members / audit export (M10).
//
// These are exported handler functions for the coordinator (src/server.mjs)
// to wire to routes and enforce with src/rbac.mjs. They use
// readCollection/writeCollection from src/store.mjs and never import
// server.mjs, so they stay testable without spinning up the server.
//
// Store shapes (see src/store.mjs):
//   connections: {[userId]: {aws: {...}, electricityMaps: {...}}} (single doc)
//   members:     {[userId]: {members: [{email, role, status, invitedAt, joinedAt}]}}
//   audit:       {[entryId]: {userId, userEmail, action, workloadId,
//                 workloadName, detail, ip, at}}
//
// Honesty rules, enforced here and in the tests:
//   - A stored AWS RoleArn is "pending-verification", never "connected".
//     Verification needs real AWS credentials; no AWS account exists yet.
//   - Electricity Maps is "configured" iff ELECTRICITYMAPS_API_KEY is set.
//   - Google sign-in needs FIREBASE_API_KEY; without it the endpoint
//     throws instead of pretending to work. Even with it, the client-side
//     "Sign in with Google" button still needs a Google Cloud OAuth
//     client (client ID), which does not exist — that is a blocker for the
//     button, not for this endpoint (see docs/SECURITY.md).

import { readCollection, writeCollection } from "./store.mjs";
import { newExternalId, isValidRoleArn, connectionStatus } from "./connections.mjs";
import { isRole, assertRole } from "./rbac.mjs";

// Methodology version stamped on audit exports so an auditor can
// re-perform a figure against the documented formula. Bump when the
// Green Score / carbon formula changes (see docs/ALGORITHM.md).
import { METHODOLOGY_VERSION } from "./methodology.mjs";

export { METHODOLOGY_VERSION };

const ITK_BASE = "https://identitytoolkit.googleapis.com/v1";

function err(message, status) {
  return Object.assign(new Error(message), { status });
}

function isEmail(value) {
  return typeof value === "string" && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim());
}

function csvCell(v) {
  if (v === null || v === undefined) return "";
  const s = String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

async function readUserDoc(collection, userId) {
  const all = await readCollection(collection);
  return all[userId] || {};
}

async function writeUserDoc(collection, userId, doc) {
  const all = await readCollection(collection);
  all[userId] = doc;
  await writeCollection(collection, all);
  return doc;
}

// --- Connections (M9) -------------------------------------------------------

// getConnections(userId) — connection status. AWS is "not-connected"
// until a RoleArn is stored; Electricity Maps is configured iff
// ELECTRICITYMAPS_API_KEY is set.
export async function getConnections(userId) {
  const doc = await readUserDoc("connections", userId);
  return connectionStatus(doc);
}

// saveAwsConnection(userId, { roleArn }) — record a customer IAM role.
// Validates the ARN shape, re-uses the account's existing externalId (so
// the customer never has to re-deploy the CloudFormation template), and
// stores status "pending-verification" — it does NOT claim "connected".
export async function saveAwsConnection(userId, { roleArn } = {}) {
  if (!isValidRoleArn(roleArn)) {
    throw err(
      "Invalid RoleArn. Expected an IAM role ARN like arn:aws:iam::123456789012:role/CarbonShiftReadOnly — copy it from the CloudFormation stack outputs.",
      400,
    );
  }
  const doc = await readUserDoc("connections", userId);
  const externalId = doc.aws?.externalId || newExternalId();
  const next = {
    ...doc,
    aws: {
      status: "pending-verification",
      externalId,
      roleArn,
      curDetected: false,
      lastSyncAt: null,
      note: "Verification requires AWS credentials — the connection is recorded and will be verified when an AWS account is linked.",
    },
    electricityMaps: { configured: Boolean(process.env.ELECTRICITYMAPS_API_KEY) },
  };
  await writeUserDoc("connections", userId, next);
  return connectionStatus(next);
}

// --- Members / RBAC (M10) ---------------------------------------------------
// `members` below is the members array from the members doc. The caller
// (server.mjs) resolves the requesting user's role via assertRole before
// calling the mutating handlers; the handlers themselves re-check the
// membership rules that must hold regardless of route wiring (e.g. the
// owner can never be removed).

export async function listMembers(userId) {
  const doc = await readUserDoc("members", userId);
  return Array.isArray(doc.members) ? doc.members : [];
}

function findMember(members, email) {
  const wanted = String(email || "").toLowerCase();
  return members.find((m) => String(m.email || "").toLowerCase() === wanted);
}

export async function inviteMember(userId, { email, role } = {}) {
  if (!isEmail(email)) throw err("Enter a valid email address to invite.", 400);
  if (!isRole(role)) throw err(`Invalid role "${role}". Roles are owner, admin, editor, viewer, auditor.`, 400);
  // The account owner cannot invite their own email — they already own
  // this organisation. (Without this guard the owner could end up listed
  // as a viewer in their own members list.)
  const owner = await readUserDoc("users", userId);
  if (String(owner.email || "").toLowerCase() === String(email).trim().toLowerCase()) {
    throw err("You cannot invite your own email address — you already own this organisation.", 400);
  }
  const members = await listMembers(userId);
  if (findMember(members, email)) {
    throw err(`"${String(email).trim()}" is already a member of this organisation.`, 400);
  }
  const member = {
    email: String(email).trim().toLowerCase(),
    role,
    status: "invited",
    invitedAt: new Date().toISOString(),
    joinedAt: null,
  };
  members.push(member);
  await writeUserDoc("members", userId, { members });
  return member;
}

export async function setMemberRole(userId, email, role) {
  if (!isRole(role)) throw err(`Invalid role "${role}". Roles are owner, admin, editor, viewer, auditor.`, 400);
  const members = await listMembers(userId);
  const member = findMember(members, email);
  if (!member) throw err(`No member with email "${email}" in this organisation.`, 404);
  if (member.role === "owner") {
    throw err("The owner's role cannot be changed. Transfer ownership first — ownership transfer is not implemented yet.", 403);
  }
  member.role = role;
  await writeUserDoc("members", userId, { members });
  return member;
}

export async function removeMember(userId, email) {
  const members = await listMembers(userId);
  const member = findMember(members, email);
  if (!member) throw err(`No member with email "${email}" in this organisation.`, 404);
  if (member.role === "owner") {
    throw err("The owner cannot be removed from the organisation.", 403);
  }
  const next = members.filter((m) => m !== member);
  await writeUserDoc("members", userId, { members: next });
  return { removed: member.email };
}

// --- Google sign-in (M10) ---------------------------------------------------
// Exchange a Google ID token (from the client-side Google sign-in button)
// for a Firebase credential via the Identity Toolkit signInWithIdp
// endpoint — the same REST base src/firebase.mjs uses
// (https://identitytoolkit.googleapis.com/v1, POST with ?key=API_KEY).
// Implemented here, not in firebase.mjs, because firebase.mjs is the
// shared Auth/Firestore client and this task must not change it.
//
// BLOCKER: the client-side button still needs a Google Cloud OAuth client
// (client ID), which does not exist. This endpoint is ready; the button
// is not. When FIREBASE_API_KEY is absent this throws — it never pretends
// sign-in worked.
export async function googleSignIn(idToken) {
  const apiKey = process.env.FIREBASE_API_KEY;
  if (!apiKey) {
    throw err(
      "Google sign-in is not configured: FIREBASE_API_KEY is not set on the server.",
      503,
    );
  }
  if (!idToken || typeof idToken !== "string") {
    throw err("A Google ID token is required.", 400);
  }
  const res = await fetch(`${ITK_BASE}/accounts:signInWithIdp?key=${apiKey}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({
      postBody: `id_token=${encodeURIComponent(idToken)}&providerId=google.com`,
      requestUri: "http://localhost",
      returnIdpCredential: true,
      returnSecureToken: true,
    }),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg = String(json?.error?.message || "");
    const code = msg.split(" : ")[0];
    if (code === "INVALID_ID_TOKEN" || code === "INVALID_CREDENTIAL") {
      throw err("That Google sign-in could not be verified. Try again.", 401);
    }
    throw err(`Google sign-in failed: ${msg || `HTTP ${res.status}`}`, 401);
  }
  return {
    uid: json.localId,
    idToken: json.idToken,
    refreshToken: json.refreshToken,
    expiresIn: Number(json.expiresIn || 3600),
    email: json.email || null,
    emailVerified: json.emailVerified === true || json.emailVerified === "true",
    provider: "google.com",
  };
}

// --- Audit export (M10) -----------------------------------------------------
// auditExportCsv(userId) — the user's audit log as CSV, oldest first, so
// an auditor can re-perform it. Header lines carry the methodology
// version and export time; the column row is
// actor,action,resource,diff,ip,time.
export async function auditExportCsv(userId) {
  const audit = await readCollection("audit");
  const mine = Object.values(audit)
    .filter((a) => a.userId === userId)
    .sort((a, b) => new Date(a.at) - new Date(b.at));
  const lines = [
    `# CarbonShift audit export — methodology version ${METHODOLOGY_VERSION}`,
    `# Exported at ${new Date().toISOString()} (UTC)`,
    "actor,action,resource,diff,ip,time",
  ];
  for (const e of mine) {
    lines.push(
      [
        csvCell(e.userEmail),
        csvCell(e.action),
        csvCell(e.workloadName || e.workloadId || ""),
        csvCell(e.detail),
        csvCell(e.ip),
        csvCell(e.at),
      ].join(","),
    );
  }
  return lines.join("\n") + "\n";
}

// Re-exported for route wiring convenience.
export { assertRole };

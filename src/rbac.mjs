// CarbonShift RBAC — roles and the permission matrix (M10).
//
// Roles (in increasing privilege):
//   viewer  — read-only: dashboards, reports, audit log, exports.
//   auditor — same permissions as viewer. The role label differs so a
//             procurement / audit reviewer is visibly distinct from an
//             internal read-only user; it grants nothing extra.
//   editor  — viewer + create workloads and schedule them.
//   admin   — everything except removing/changing the owner.
//   owner   — everything, including member management and removing the
//             owner themself is forbidden (see removeMember in
//             src/api-security.mjs — the owner cannot be removed at all).
//
// Per-team scoping is NOT implemented yet: every member sees the whole
// account. That is a known gap — see docs/SECURITY.md (roadmap).
// The coordinator (src/server.mjs) enforces this matrix at the route
// layer; this module is the single source of truth for it.

export const ROLES = ["owner", "admin", "editor", "viewer", "auditor"];

// Higher number = more privilege. Viewer and auditor sit at the same
// level: the auditor label is for procurement, not for extra power.
export const ROLE_HIERARCHY = Object.freeze({
  owner: 4,
  admin: 3,
  editor: 2,
  viewer: 1,
  auditor: 1,
});

export const ACTIONS = [
  "read",
  "create-workload",
  "schedule",
  "manage-budgets",
  "manage-members",
  "manage-connections",
  "export",
  "view-audit",
];

const ALL_ACTIONS = new Set(ACTIONS);

// Permission matrix: role -> set of allowed actions.
export const PERMISSIONS = Object.freeze({
  owner: new Set(ALL_ACTIONS),
  admin: new Set(ALL_ACTIONS),
  editor: new Set(["read", "create-workload", "schedule", "export", "view-audit"]),
  viewer: new Set(["read", "export", "view-audit"]),
  auditor: new Set(["read", "export", "view-audit"]),
});

export function isRole(role) {
  return typeof role === "string" && ROLES.includes(role);
}

// can(role, action) — false for unknown roles and unknown actions, never
// throws, so a bad value fails closed.
export function can(role, action) {
  const perms = PERMISSIONS[role];
  if (!perms) return false;
  return perms.has(action);
}

// Resolve a user's role from a members list:
//   members = [{ email, role, status, invitedAt, joinedAt }]
// `user` is { email, role? } — an explicit user.role wins (used by the
// server when it already resolved the role). Otherwise the member record
// matching the user's email (case-insensitive) decides. If the members
// list is empty/absent the account has no team yet and the requesting
// user is the owner (bootstrap). Returns null when the user is not a
// member of a non-empty team.
export function roleOf(user, members) {
  if (user && typeof user.role === "string" && isRole(user.role)) return user.role;
  const list = Array.isArray(members) ? members : [];
  if (list.length === 0) return "owner";
  const email = String(user?.email || "").toLowerCase();
  const member = list.find((m) => String(m.email || "").toLowerCase() === email);
  return member ? member.role : null;
}

// assertRole(user, members, action) — throws a 403-style error when the
// user may not perform `action`. `members` is the members list as above
// (or the whole members doc — roleOf tolerates either shape via the list
// check; callers should pass the array). The error carries .status = 403
// and a message naming the role and the action, so the API can return it
// verbatim.
export function assertRole(user, members, action) {
  const list = Array.isArray(members) ? members : members?.members;
  const role = roleOf(user, list);
  if (role === null) {
    throw Object.assign(
      new Error("You are not a member of this organisation."),
      { status: 403 },
    );
  }
  if (!can(role, action)) {
    throw Object.assign(
      new Error(`Role "${role}" cannot perform "${action}". Ask an admin or the owner to grant access.`),
      { status: 403 },
    );
  }
  return role;
}

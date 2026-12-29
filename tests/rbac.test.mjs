// Tests for the RBAC matrix (src/rbac.mjs) — pure, no I/O.
// Matrix (see docs/SECURITY.md): owner all; admin all; editor read,
// create-workload, schedule, export, view-audit; viewer and auditor read,
// export, view-audit only. Auditor has the same permissions as viewer —
// the label differs for procurement, not for power.
import test from "node:test";
import assert from "node:assert/strict";
import {
  ROLES, ACTIONS, ROLE_HIERARCHY, PERMISSIONS, can, isRole, roleOf, assertRole,
} from "../src/rbac.mjs";

test("roles and actions are the documented set", () => {
  assert.deepEqual([...ROLES].sort(), ["admin", "auditor", "editor", "owner", "viewer"]);
  assert.deepEqual([...ACTIONS].sort(), [
    "create-workload", "export", "manage-budgets", "manage-connections",
    "manage-members", "read", "schedule", "view-audit",
  ]);
});

test("owner and admin can do everything", () => {
  for (const role of ["owner", "admin"]) {
    for (const action of ACTIONS) {
      assert.equal(can(role, action), true, `${role} should be able to ${action}`);
    }
    assert.equal(PERMISSIONS[role].size, ACTIONS.length);
  }
});

test("editor can read, create, schedule, export and view audit — nothing else", () => {
  const allowed = ["read", "create-workload", "schedule", "export", "view-audit"];
  const denied = ["manage-budgets", "manage-members", "manage-connections"];
  for (const a of allowed) assert.equal(can("editor", a), true, `editor should ${a}`);
  for (const a of denied) assert.equal(can("editor", a), false, `editor should not ${a}`);
});

test("viewer and auditor have identical, read-only permissions", () => {
  const allowed = ["read", "export", "view-audit"];
  const denied = ["create-workload", "schedule", "manage-budgets", "manage-members", "manage-connections"];
  for (const role of ["viewer", "auditor"]) {
    for (const a of allowed) assert.equal(can(role, a), true, `${role} should ${a}`);
    for (const a of denied) assert.equal(can(role, a), false, `${role} should not ${a}`);
  }
  assert.deepEqual([...PERMISSIONS.viewer].sort(), [...PERMISSIONS.auditor].sort());
  assert.equal(ROLE_HIERARCHY.auditor, ROLE_HIERARCHY.viewer);
});

test("unknown roles and actions fail closed", () => {
  assert.equal(can("superuser", "read"), false);
  assert.equal(can("owner", "delete-everything"), false);
  assert.equal(can(undefined, "read"), false);
  assert.equal(can("viewer", undefined), false);
  assert.equal(isRole("superuser"), false);
  assert.equal(isRole("owner"), true);
});

test("role hierarchy: owner > admin > editor > viewer = auditor", () => {
  assert.ok(ROLE_HIERARCHY.owner > ROLE_HIERARCHY.admin);
  assert.ok(ROLE_HIERARCHY.admin > ROLE_HIERARCHY.editor);
  assert.ok(ROLE_HIERARCHY.editor > ROLE_HIERARCHY.viewer);
  assert.equal(ROLE_HIERARCHY.viewer, ROLE_HIERARCHY.auditor);
});

const members = [
  { email: "owner@example.com", role: "owner", status: "active" },
  { email: "ed@example.com", role: "editor", status: "active" },
  { email: "view@example.com", role: "viewer", status: "active" },
];

test("roleOf resolves by email, case-insensitively; explicit role wins", () => {
  assert.equal(roleOf({ email: "ED@example.com" }, members), "editor");
  assert.equal(roleOf({ email: "owner@example.com", role: "viewer" }, members), "viewer");
  assert.equal(roleOf({ email: "stranger@example.com" }, members), null);
});

test("roleOf with no team yet treats the user as the owner (bootstrap)", () => {
  assert.equal(roleOf({ email: "first@example.com" }, []), "owner");
  assert.equal(roleOf({ email: "first@example.com" }, null), "owner");
});

test("assertRole allows permitted actions and throws 403 with a clear message otherwise", () => {
  assert.equal(assertRole({ email: "ed@example.com" }, members, "schedule"), "editor");
  assert.equal(assertRole({ email: "owner@example.com" }, members, "manage-members"), "owner");
  assert.throws(
    () => assertRole({ email: "view@example.com" }, members, "schedule"),
    (e) => e.status === 403 && /viewer/.test(e.message) && /schedule/.test(e.message),
  );
  assert.throws(
    () => assertRole({ email: "stranger@example.com" }, members, "read"),
    (e) => e.status === 403 && /not a member/.test(e.message),
  );
});

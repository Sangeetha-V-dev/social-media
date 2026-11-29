import { describe, expect, it } from "vitest";

import {
  PERMISSION_MATRIX,
  PERMISSIONS,
  ROLES,
  assignableRoles,
  can,
  canAll,
  canAny,
  canChangeMemberRole,
  canDeleteMedia,
  canDeletePost,
  canEditPost,
  canInviteWithRole,
  canRemoveMember,
  compareRoles,
  isPermission,
  isRole,
  isRoleAtLeast,
  mustSubmitForApproval,
  permissionsFor,
  roleRank,
  type Permission,
  type Role,
} from "./permissions";

// Written out by hand from docs/SECURITY_ARCHITECTURE.md section 4.1, one entry per table
// row, columns in the order owner, admin, editor, contributor, viewer.
// It is deliberately not derived from PERMISSION_MATRIX.
const Y = true;
const n = false;
type Row = readonly [Permission[], readonly [boolean, boolean, boolean, boolean, boolean]];

const DOCUMENTED_TABLE: readonly Row[] = [
  [["workspace.read"], [Y, Y, Y, Y, Y]],
  [["workspace.update"], [Y, Y, n, n, n]],
  [["workspace.delete", "workspace.transfer_ownership"], [Y, n, n, n, n]],
  [["billing.manage"], [Y, n, n, n, n]],
  [["team.invite", "team.remove", "team.change_role"], [Y, Y, n, n, n]],
  [["accounts.connect", "accounts.disconnect"], [Y, Y, n, n, n]],
  [["accounts.read"], [Y, Y, Y, Y, Y]],
  [["media.upload"], [Y, Y, Y, Y, n]],
  // `media.delete`: contributor = "own"
  [["media.delete_any"], [Y, Y, Y, n, n]],
  [["media.delete_own"], [Y, Y, Y, Y, n]],
  [["posts.create", "posts.edit_own"], [Y, Y, Y, Y, n]],
  [["posts.edit_any", "posts.delete_any"], [Y, Y, Y, n, n]],
  // `posts.schedule`, `posts.publish`: contributor = "submits for approval"
  [["posts.schedule", "posts.publish"], [Y, Y, Y, n, n]],
  [["posts.submit_for_approval"], [Y, Y, Y, Y, n]],
  [["posts.approve"], [Y, Y, Y, n, n]],
  [["engagement.read"], [Y, Y, Y, Y, Y]],
  [["engagement.reply", "engagement.hide", "engagement.assign"], [Y, Y, Y, n, n]],
  [["engagement.approve_ai_reply"], [Y, Y, Y, n, n]],
  [["ai.use"], [Y, Y, Y, Y, n]],
  [["automations.manage"], [Y, Y, n, n, n]],
  [["automations.enable_auto_send"], [Y, Y, n, n, n]],
  [["analytics.read", "predictions.read"], [Y, Y, Y, Y, Y]],
  [["analytics.export"], [Y, Y, Y, n, n]],
  [["audit.read"], [Y, Y, n, n, n]],
];

const COLUMN_ROLES: readonly Role[] = ["owner", "admin", "editor", "contributor", "viewer"];

const CASES = DOCUMENTED_TABLE.flatMap(([permissions, columns]) =>
  permissions.flatMap((permission) =>
    COLUMN_ROLES.map((role, index) => ({ permission, role, expected: columns[index] === true })),
  ),
);

describe("permission matrix", () => {
  it.each(CASES)("$role / $permission -> $expected", ({ permission, role, expected }) => {
    expect(can(role, permission)).toBe(expected);
  });

  it("covers every permission exactly once and every role", () => {
    const tested = DOCUMENTED_TABLE.flatMap(([permissions]) => permissions);
    expect([...tested].sort()).toEqual([...PERMISSIONS].sort());
    expect(Object.keys(PERMISSION_MATRIX).sort()).toEqual([...PERMISSIONS].sort());
    expect(COLUMN_ROLES).toEqual(ROLES);
    expect(CASES).toHaveLength(PERMISSIONS.length * ROLES.length);
  });

  it("returns false for values outside the types", () => {
    expect(can("superuser" as Role, "workspace.read")).toBe(false);
    expect(can("owner", "everything.do" as Permission)).toBe(false);
    expect(can("owner", "constructor" as Permission)).toBe(false);
  });

  it("canAll / canAny / permissionsFor", () => {
    expect(canAll("editor", ["posts.create", "posts.publish"])).toBe(true);
    expect(canAll("contributor", ["posts.create", "posts.publish"])).toBe(false);
    expect(canAny("contributor", ["posts.create", "posts.publish"])).toBe(true);
    expect(canAny("viewer", ["posts.create", "posts.publish"])).toBe(false);
    expect(permissionsFor("owner")).toEqual([...PERMISSIONS]);
    expect(permissionsFor("viewer")).toEqual([
      "workspace.read",
      "accounts.read",
      "engagement.read",
      "analytics.read",
      "predictions.read",
    ]);
  });

  it("guards", () => {
    expect(isRole("admin")).toBe(true);
    expect(isRole("root")).toBe(false);
    expect(isRole(null)).toBe(false);
    expect(isPermission("ai.use")).toBe(true);
    expect(isPermission("media.delete")).toBe(false);
  });
});

describe("ownership nuances", () => {
  it.each<[Role, boolean, boolean]>([
    ["owner", true, true],
    ["owner", false, true],
    ["admin", false, true],
    ["editor", false, true],
    ["contributor", true, true],
    ["contributor", false, false],
    ["viewer", true, false],
    ["viewer", false, false],
  ])("media delete: %s, own=%s -> %s", (role, isOwn, expected) => {
    expect(canDeleteMedia(role, { isOwn })).toBe(expected);
  });

  it.each<[Role, boolean, boolean]>([
    ["owner", false, true],
    ["admin", false, true],
    ["editor", false, true],
    ["contributor", true, true],
    ["contributor", false, false],
    ["viewer", true, false],
  ])("post edit and delete: %s, own=%s -> %s", (role, isOwn, expected) => {
    expect(canEditPost(role, { isOwn })).toBe(expected);
    expect(canDeletePost(role, { isOwn })).toBe(expected);
  });

  it.each<[Role, boolean]>([
    ["owner", false],
    ["admin", false],
    ["editor", false],
    ["contributor", true],
    ["viewer", false],
  ])("must submit for approval: %s -> %s", (role, expected) => {
    expect(mustSubmitForApproval(role)).toBe(expected);
  });
});

describe("role comparison", () => {
  it("ranks roles from viewer (0) to owner (4)", () => {
    expect(ROLES.map(roleRank)).toEqual([4, 3, 2, 1, 0]);
    expect(compareRoles("owner", "admin")).toBeGreaterThan(0);
    expect(compareRoles("viewer", "editor")).toBeLessThan(0);
    expect(compareRoles("editor", "editor")).toBe(0);
    expect(isRoleAtLeast("admin", "editor")).toBe(true);
    expect(isRoleAtLeast("editor", "editor")).toBe(true);
    expect(isRoleAtLeast("contributor", "editor")).toBe(false);
  });

  it("an admin cannot change the owner's role, and nobody is made owner by a role change", () => {
    expect(canChangeMemberRole("admin", "owner", "editor")).toBe(false);
    expect(canChangeMemberRole("owner", "owner", "admin")).toBe(false);
    expect(canChangeMemberRole("admin", "editor", "owner")).toBe(false);
    expect(canChangeMemberRole("owner", "admin", "owner")).toBe(false);
  });

  it("owners and admins change other roles; lower roles change none", () => {
    expect(canChangeMemberRole("owner", "admin", "viewer")).toBe(true);
    expect(canChangeMemberRole("admin", "admin", "editor")).toBe(true);
    expect(canChangeMemberRole("admin", "viewer", "admin")).toBe(true);
    for (const role of ["editor", "contributor", "viewer"] as const) {
      expect(canChangeMemberRole(role, "viewer", "contributor")).toBe(false);
    }
  });

  it("removal and invitations", () => {
    expect(canRemoveMember("admin", "owner")).toBe(false);
    expect(canRemoveMember("owner", "owner")).toBe(false);
    expect(canRemoveMember("admin", "admin")).toBe(true);
    expect(canRemoveMember("editor", "viewer")).toBe(false);
    expect(canInviteWithRole("admin", "admin")).toBe(true);
    expect(canInviteWithRole("admin", "owner")).toBe(false);
    expect(canInviteWithRole("owner", "owner")).toBe(false);
    expect(canInviteWithRole("editor", "viewer")).toBe(false);
    expect(assignableRoles("owner")).toEqual(["admin", "editor", "contributor", "viewer"]);
    expect(assignableRoles("admin")).toEqual(["admin", "editor", "contributor", "viewer"]);
    expect(assignableRoles("editor")).toEqual([]);
  });
});

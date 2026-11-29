/**
 * Roles and the permission matrix. docs/SECURITY_ARCHITECTURE.md section 4.1.
 *
 * Pure and client-safe: no database, no session, no `server-only`. Server checks
 * (`requirePermission`) and the UI `PermissionGate` both read this one map.
 * The UI use is a convenience only; the server decides.
 *
 * How the table's nuances are expressed:
 * - `media.delete` "own" for contributors  -> `media.delete_own` vs `media.delete_any`
 *   (use `canDeleteMedia(role, { isOwn })`).
 * - `posts.schedule` / `posts.publish` "submits for approval" for contributors ->
 *   contributors do NOT hold those two permissions; they hold `posts.submit_for_approval`
 *   (use `mustSubmitForApproval(role)`).
 * - `team.*` "not the owner's role" for admins -> `canChangeMemberRole`, `canRemoveMember`,
 *   `canInviteWithRole`.
 * - Rows that the table lists without an id ("transfer ownership", "hide", "assign") get
 *   their own permission ids.
 */

/** Highest to lowest. */
export const ROLES = ["owner", "admin", "editor", "contributor", "viewer"] as const;

export type Role = (typeof ROLES)[number];

export const PERMISSIONS = [
  "workspace.read",
  "workspace.update",
  "workspace.delete",
  "workspace.transfer_ownership",
  "billing.manage",
  "team.invite",
  "team.remove",
  "team.change_role",
  "accounts.connect",
  "accounts.disconnect",
  "accounts.read",
  "media.upload",
  "media.delete_own",
  "media.delete_any",
  "posts.create",
  "posts.edit_own",
  "posts.edit_any",
  "posts.delete_any",
  "posts.submit_for_approval",
  "posts.schedule",
  "posts.publish",
  "posts.approve",
  "engagement.read",
  "engagement.reply",
  "engagement.hide",
  "engagement.assign",
  "engagement.approve_ai_reply",
  "ai.use",
  "automations.manage",
  "automations.enable_auto_send",
  "analytics.read",
  "predictions.read",
  "analytics.export",
  "audit.read",
] as const;

export type Permission = (typeof PERMISSIONS)[number];

const OWNER_ONLY = ["owner"] as const;
const MANAGERS = ["owner", "admin"] as const;
const EDITORS = ["owner", "admin", "editor"] as const;
const AUTHORS = ["owner", "admin", "editor", "contributor"] as const;
const EVERYONE = ROLES;

/** Which roles hold each permission. One line per permission, in the order of the documented table. */
export const PERMISSION_MATRIX: Readonly<Record<Permission, readonly Role[]>> = {
  "workspace.read": EVERYONE,
  "workspace.update": MANAGERS,
  "workspace.delete": OWNER_ONLY,
  "workspace.transfer_ownership": OWNER_ONLY,
  "billing.manage": OWNER_ONLY,
  "team.invite": MANAGERS,
  "team.remove": MANAGERS,
  "team.change_role": MANAGERS,
  "accounts.connect": MANAGERS,
  "accounts.disconnect": MANAGERS,
  "accounts.read": EVERYONE,
  "media.upload": AUTHORS,
  "media.delete_own": AUTHORS,
  "media.delete_any": EDITORS,
  "posts.create": AUTHORS,
  "posts.edit_own": AUTHORS,
  "posts.edit_any": EDITORS,
  "posts.delete_any": EDITORS,
  "posts.submit_for_approval": AUTHORS,
  "posts.schedule": EDITORS,
  "posts.publish": EDITORS,
  "posts.approve": EDITORS,
  "engagement.read": EVERYONE,
  "engagement.reply": EDITORS,
  "engagement.hide": EDITORS,
  "engagement.assign": EDITORS,
  "engagement.approve_ai_reply": EDITORS,
  "ai.use": AUTHORS,
  "automations.manage": MANAGERS,
  "automations.enable_auto_send": MANAGERS,
  "analytics.read": EVERYONE,
  "predictions.read": EVERYONE,
  "analytics.export": EDITORS,
  "audit.read": MANAGERS,
};

export function isRole(value: unknown): value is Role {
  return typeof value === "string" && (ROLES as readonly string[]).includes(value);
}

export function isPermission(value: unknown): value is Permission {
  return typeof value === "string" && (PERMISSIONS as readonly string[]).includes(value);
}

/** True when `role` holds `permission`. Unknown roles or permissions get `false`. */
export function can(role: Role, permission: Permission): boolean {
  // The guard keeps inherited object keys such as "constructor" out of the lookup.
  return isPermission(permission) && PERMISSION_MATRIX[permission].includes(role);
}

/** True when `role` holds every listed permission. */
export function canAll(role: Role, permissions: readonly Permission[]): boolean {
  return permissions.every((permission) => can(role, permission));
}

/** True when `role` holds at least one listed permission. */
export function canAny(role: Role, permissions: readonly Permission[]): boolean {
  return permissions.some((permission) => can(role, permission));
}

/** Every permission `role` holds, in matrix order. */
export function permissionsFor(role: Role): Permission[] {
  return PERMISSIONS.filter((permission) => can(role, permission));
}

// --- Ownership-dependent checks -------------------------------------------------

export type OwnershipContext = {
  /** True when the acting user created the item. Decide this on the server from the row. */
  readonly isOwn: boolean;
};

/** Editors and above delete any asset; contributors only their own. */
export function canDeleteMedia(role: Role, { isOwn }: OwnershipContext): boolean {
  return can(role, "media.delete_any") || (isOwn && can(role, "media.delete_own"));
}

/** Editors and above edit any post; contributors only their own. */
export function canEditPost(role: Role, { isOwn }: OwnershipContext): boolean {
  return can(role, "posts.edit_any") || (isOwn && can(role, "posts.edit_own"));
}

/**
 * Editors and above delete any post; contributors only their own
 * (`deletePostAction`: `posts.edit_own` / `posts.delete_any` in docs/API_DOCUMENTATION.md).
 */
export function canDeletePost(role: Role, { isOwn }: OwnershipContext): boolean {
  return can(role, "posts.delete_any") || (isOwn && can(role, "posts.edit_own"));
}

/**
 * True for a role that can write posts but cannot schedule or publish them itself
 * (contributor): its posts go to an approver instead.
 */
export function mustSubmitForApproval(role: Role): boolean {
  return can(role, "posts.submit_for_approval") && !can(role, "posts.schedule");
}

// --- Role comparison ------------------------------------------------------------

/** Higher number means more access: viewer 0 … owner 4. */
export function roleRank(role: Role): number {
  return ROLES.length - 1 - ROLES.indexOf(role);
}

/** Positive when `a` outranks `b`, negative when lower, 0 when equal. */
export function compareRoles(a: Role, b: Role): number {
  return roleRank(a) - roleRank(b);
}

export function isRoleAtLeast(role: Role, minimum: Role): boolean {
  return roleRank(role) >= roleRank(minimum);
}

/**
 * Roles the actor may give to an invitee or to an existing member.
 * Never `owner`: ownership moves only through "transfer ownership".
 */
export function assignableRoles(actorRole: Role): Role[] {
  if (!can(actorRole, "team.change_role")) return [];
  return ROLES.filter((role) => role !== "owner");
}

/** True when the actor may invite someone with `invitedRole`. */
export function canInviteWithRole(actorRole: Role, invitedRole: Role): boolean {
  return can(actorRole, "team.invite") && invitedRole !== "owner";
}

/**
 * True when the actor may change a member from `targetRole` to `newRole`.
 * - the actor needs `team.change_role` (owner or admin)
 * - the owner's role is never changed here, by anyone (an admin cannot touch it;
 *   the owner uses "transfer ownership")
 * - nobody is promoted to owner here
 * Whether the actor is changing their own row is for the caller to decide (it needs user IDs).
 */
export function canChangeMemberRole(actorRole: Role, targetRole: Role, newRole: Role): boolean {
  if (!can(actorRole, "team.change_role")) return false;
  if (targetRole === "owner" || newRole === "owner") return false;
  return true;
}

/** True when the actor may remove a member who has `targetRole`. The owner cannot be removed. */
export function canRemoveMember(actorRole: Role, targetRole: Role): boolean {
  return can(actorRole, "team.remove") && targetRole !== "owner";
}

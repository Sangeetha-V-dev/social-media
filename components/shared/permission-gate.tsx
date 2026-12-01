import type { ReactNode } from "react";

import { canAll, type Permission, type Role } from "@/lib/dal/permissions";

export type PermissionGateProps = {
  /** The caller's role in the current workspace (from `requireWorkspace`). */
  role: Role;
  /** One permission, or several that are all required. */
  permission: Permission | readonly Permission[];
  /** Shown instead when the role lacks the permission. Default: nothing. */
  fallback?: ReactNode;
  children: ReactNode;
};

/**
 * Hides its children when the role lacks a permission.
 *
 * UI convenience only, not a security boundary: every Server Action and page
 * checks the permission again on the server (docs/SECURITY_ARCHITECTURE.md 4.2).
 */
export function PermissionGate({ role, permission, fallback = null, children }: PermissionGateProps) {
  const required = typeof permission === "string" ? [permission] : permission;
  // An empty list is a mistake by the caller; hiding is the safe reading of it.
  return required.length > 0 && canAll(role, required) ? children : fallback;
}

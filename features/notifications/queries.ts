import "server-only";

import { requireWorkspace } from "@/lib/dal/workspace";
import { logger } from "@/lib/logger";

import {
  BELL_NOTIFICATION_LIMIT,
  NOTIFICATION_SEVERITIES,
  type NotificationDto,
  type NotificationSeverity,
} from "./types";

const MAX_RECENT_LIMIT = 50;

function toSeverity(value: string): NotificationSeverity {
  return (NOTIFICATION_SEVERITIES as readonly string[]).includes(value)
    ? (value as NotificationSeverity)
    : "info";
}

/** Same rule as the table's check constraint; a path that fails it is not linked. */
function toInternalPath(value: string | null): string | null {
  return value && value.startsWith("/") && !value.startsWith("//") && !value.includes("\\")
    ? value
    : null;
}

/**
 * The caller's newest notifications in this workspace, newest first.
 * Own rows only: the query filters by user and workspace, and RLS enforces both.
 */
export async function listRecentNotifications(
  workspaceSlug: string,
  limit: number = BELL_NOTIFICATION_LIMIT,
): Promise<NotificationDto[]> {
  const { user, workspace, supabase } = await requireWorkspace(workspaceSlug);
  const safeLimit = Math.min(Math.max(Math.trunc(limit) || 1, 1), MAX_RECENT_LIMIT);

  const { data, error } = await supabase
    .from("notifications")
    .select("id, type, severity, title, body, action_url, read_at, created_at")
    .eq("workspace_id", workspace.id)
    .eq("user_id", user.id)
    .order("created_at", { ascending: false })
    .order("id", { ascending: false })
    .limit(safeLimit);

  if (error) {
    logger.error("Notification list failed", { code: error.code, message: error.message });
    throw new Error("Notification list failed");
  }

  return data.map((row) => ({
    id: row.id,
    type: row.type,
    severity: toSeverity(row.severity),
    title: row.title,
    body: row.body,
    actionUrl: toInternalPath(row.action_url),
    readAt: row.read_at,
    createdAt: row.created_at,
  }));
}

/** How many of the caller's notifications in this workspace are unread. */
export async function countUnreadNotifications(workspaceSlug: string): Promise<number> {
  const { user, workspace, supabase } = await requireWorkspace(workspaceSlug);

  const { count, error } = await supabase
    .from("notifications")
    .select("id", { count: "exact", head: true })
    .eq("workspace_id", workspace.id)
    .eq("user_id", user.id)
    .is("read_at", null);

  if (error) {
    logger.error("Notification count failed", { code: error.code, message: error.message });
    throw new Error("Notification count failed");
  }

  return count ?? 0;
}

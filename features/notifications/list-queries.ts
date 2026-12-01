import "server-only";

import { decodeKeysetCursor, keysetFilter, toKeysetPage, type KeysetPage } from "@/features/audit/types";
import { requireWorkspace } from "@/lib/dal/workspace";
import { logger } from "@/lib/logger";

import { NOTIFICATION_SEVERITIES, type NotificationDto, type NotificationSeverity } from "./types";

/**
 * The full, paginated notification list of the notifications page. The bell keeps using
 * `listRecentNotifications` in queries.ts.
 */

export const NOTIFICATION_FILTERS = ["all", "unread", "problems"] as const;
export type NotificationFilter = (typeof NOTIFICATION_FILTERS)[number];

export const NOTIFICATIONS_PAGE_SIZE = 20;

/** `?filter=` from the URL. Anything unknown means "all". */
export function parseNotificationFilter(value: string | string[] | undefined): NotificationFilter {
  const single = Array.isArray(value) ? value[0] : value;
  return (NOTIFICATION_FILTERS as readonly string[]).includes(single ?? "")
    ? (single as NotificationFilter)
    : "all";
}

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
 * One page of the caller's notifications in this workspace, newest first, with keyset
 * pagination on `(created_at, id)`. Own rows only: the query filters by user and workspace,
 * and Row Level Security enforces both.
 *
 * @param cursor Opaque cursor from a previous page; anything else gives the first page.
 */
export async function listNotificationsPage(
  workspaceSlug: string,
  filter: NotificationFilter = "all",
  cursor?: string | null,
): Promise<KeysetPage<NotificationDto>> {
  const { user, workspace, supabase } = await requireWorkspace(workspaceSlug);
  const position = decodeKeysetCursor(cursor);
  const backwards = position?.direction === "prev";

  let query = supabase
    .from("notifications")
    .select("id, type, severity, title, body, action_url, read_at, created_at")
    .eq("workspace_id", workspace.id)
    .eq("user_id", user.id);

  if (filter === "unread") query = query.is("read_at", null);
  if (filter === "problems") query = query.in("severity", ["warning", "error"]);
  if (position) query = query.or(keysetFilter(position));

  const { data, error } = await query
    .order("created_at", { ascending: backwards })
    .order("id", { ascending: backwards })
    .limit(NOTIFICATIONS_PAGE_SIZE + 1);

  if (error) {
    logger.error("Notification page failed", { code: error.code, message: error.message });
    throw new Error("Notification page failed");
  }

  const rows: NotificationDto[] = data.map((row) => ({
    id: row.id,
    type: row.type,
    severity: toSeverity(row.severity),
    title: row.title,
    body: row.body,
    actionUrl: toInternalPath(row.action_url),
    readAt: row.read_at,
    createdAt: row.created_at,
  }));

  return toKeysetPage(rows, NOTIFICATIONS_PAGE_SIZE, position);
}

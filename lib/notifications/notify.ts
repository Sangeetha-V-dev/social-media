import "server-only";

import { logger } from "@/lib/logger";
import { createAdminClient } from "@/lib/supabase/admin";

/**
 * In-app notifications. docs/PROJECT_ARCHITECTURE.md section 11.
 *
 * Rows are inserted with the admin client (users have no insert grant). A database
 * trigger then broadcasts each new row to the private channel `user:<id>:notifications`.
 */

export type NotificationSeverity = "info" | "success" | "warning" | "error";

export type NotificationPayload = {
  /** From a trusted context (verified membership or a job row), never from request input. */
  workspaceId: string;
  /** Dotted name, for example `member.role_changed` or `post.failed`. */
  type: string;
  severity?: NotificationSeverity;
  title: string;
  /** A short summary. Never a token, and never the full text of a private message. */
  body?: string | null;
  entityType?: string | null;
  entityId?: string | null;
  /** Relative path inside the app (`/w/acme/posts/…`). Anything else is dropped. */
  actionUrl?: string | null;
  /**
   * When set, a user gets at most one notification with this key: a second call with the
   * same key is ignored (upsert on `(user_id, dedupe_key)`).
   */
  dedupeKey?: string | null;
};

export type NotifyResult = {
  /** False when nothing could be written. The caller's own work is not affected. */
  ok: boolean;
  /** Users the notification was addressed to, after removing non-members and duplicates. */
  recipients: number;
};

const MAX_TITLE_LENGTH = 200;
const MAX_BODY_LENGTH = 1000;

function isRelativeAppPath(value: string): boolean {
  return value.startsWith("/") && !value.startsWith("//") && !value.includes("\\");
}

/**
 * Sends one notification to each listed user who is an active member of the workspace.
 * Users outside the workspace are skipped, so a wrong id can never leak a title across tenants.
 * Never throws.
 */
export async function notify(
  userIds: readonly string[],
  payload: NotificationPayload,
): Promise<NotifyResult> {
  const uniqueIds = [...new Set(userIds)].filter((id) => id.length > 0);
  if (uniqueIds.length === 0) return { ok: true, recipients: 0 };

  try {
    const admin = createAdminClient();

    const { data: members, error: membersError } = await admin
      .from("workspace_members")
      .select("user_id")
      .eq("workspace_id", payload.workspaceId)
      .eq("status", "active")
      .in("user_id", uniqueIds);

    if (membersError) {
      logger.error("Notification recipients could not be checked", {
        type: payload.type,
        workspaceId: payload.workspaceId,
        code: membersError.code,
        reason: membersError.message,
      });
      return { ok: false, recipients: 0 };
    }

    const recipients = (members ?? []).map((member) => member.user_id);
    if (recipients.length === 0) return { ok: true, recipients: 0 };

    const actionUrl =
      payload.actionUrl && isRelativeAppPath(payload.actionUrl) ? payload.actionUrl : null;
    const dedupeKey = payload.dedupeKey || null;

    const rows = recipients.map((userId) => ({
      workspace_id: payload.workspaceId,
      user_id: userId,
      type: payload.type,
      severity: payload.severity ?? "info",
      title: payload.title.slice(0, MAX_TITLE_LENGTH),
      body: payload.body ? payload.body.slice(0, MAX_BODY_LENGTH) : null,
      entity_type: payload.entityType ?? null,
      entity_id: payload.entityId ?? null,
      action_url: actionUrl,
      dedupe_key: dedupeKey,
    }));

    const { error } = dedupeKey
      ? await admin
          .from("notifications")
          .upsert(rows, { onConflict: "user_id,dedupe_key", ignoreDuplicates: true })
      : await admin.from("notifications").insert(rows);

    if (error) {
      logger.error("Notification could not be written", {
        type: payload.type,
        workspaceId: payload.workspaceId,
        code: error.code,
        reason: error.message,
      });
      return { ok: false, recipients: 0 };
    }
    return { ok: true, recipients: recipients.length };
  } catch (error) {
    logger.error("Notification could not be written", { type: payload.type, error });
    return { ok: false, recipients: 0 };
  }
}

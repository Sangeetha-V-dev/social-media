import "server-only";

import { env } from "@/config/env";
import { siteConfig } from "@/config/site";
import { logger } from "@/lib/logger";
import { createAdminClient, type AdminSupabaseClient } from "@/lib/supabase/admin";

import { sendEmail } from "./mailer";
import { resolveNotificationChannels } from "./preferences";
import { notificationEmail } from "./templates";

/**
 * Notifications. docs/PROJECT_ARCHITECTURE.md section 11.
 *
 * In-app rows are inserted with the admin client (users have no insert grant). A database
 * trigger then broadcasts each new row to the private channel `user:<id>:notifications`.
 *
 * Every recipient's `profiles.notification_settings` is applied here, per channel, with the
 * rules of ./preferences.ts (including the types that can never be switched off):
 * - no in-app row is written for a user who switched that category's in-app channel off;
 * - an email (only when the caller asks for one with `email: true`) goes only to users whose
 *   email channel is on.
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
  /**
   * Also send the notification by email to the recipients whose email channel is on.
   * Default false.
   *
   * With a `dedupeKey` the in-app row is the only record that a notification was delivered,
   * so the email goes only to users whose row was created by this call. A user who switched
   * the in-app channel off has no such row and gets no email for a deduplicated notification
   * (sending it would repeat on every run). Types that cannot be switched off always have
   * the row.
   */
  email?: boolean;
};

export type NotifyResult = {
  /** False when nothing could be written. The caller's own work is not affected. */
  ok: boolean;
  /** In-app notifications addressed, after removing non-members, duplicates and opt-outs. */
  recipients: number;
  /** Emails the provider accepted. */
  emails: number;
};

const MAX_TITLE_LENGTH = 200;
const MAX_BODY_LENGTH = 1000;

function isRelativeAppPath(value: string): boolean {
  return value.startsWith("/") && !value.startsWith("//") && !value.includes("\\");
}

/** Stored settings per user. A user whose settings cannot be read gets the defaults (everything on). */
async function loadSettings(
  admin: AdminSupabaseClient,
  userIds: readonly string[],
  type: string,
): Promise<Map<string, unknown>> {
  const settings = new Map<string, unknown>();
  const { data, error } = await admin.from("profiles").select("id, notification_settings").in("id", [...userIds]);
  if (error) {
    // Delivering too much is the safe failure: a switch must not hide a notification by accident.
    logger.warn("Notification settings could not be read; using the defaults", { type, code: error.code });
    return settings;
  }
  for (const profile of data ?? []) settings.set(profile.id, profile.notification_settings);
  return settings;
}

async function sendNotificationEmails(
  admin: AdminSupabaseClient,
  userIds: readonly string[],
  message: { type: string; title: string; body: string | null; actionUrl: string | null },
): Promise<number> {
  let sent = 0;
  for (const userId of userIds) {
    try {
      // The address lives in auth.users; profiles has no email column.
      const { data, error } = await admin.auth.admin.getUserById(userId);
      const to = data?.user?.email;
      if (error || !to) {
        logger.warn("Notification email skipped: the address could not be read", { type: message.type, userId });
        continue;
      }
      const result = await sendEmail(
        notificationEmail({
          to,
          appName: siteConfig.name,
          title: message.title,
          body: message.body,
          actionUrl: message.actionUrl ? new URL(message.actionUrl, env.NEXT_PUBLIC_APP_URL).toString() : null,
        }),
      );
      if (result.sent) sent += 1;
    } catch (error) {
      logger.warn("Notification email could not be sent", { type: message.type, userId, error });
    }
  }
  return sent;
}

/**
 * Sends one notification to each listed user who is an active member of the workspace, on
 * the channels that user's settings allow.
 * Users outside the workspace are skipped, so a wrong id can never leak a title across tenants.
 * Never throws.
 */
export async function notify(
  userIds: readonly string[],
  payload: NotificationPayload,
): Promise<NotifyResult> {
  const uniqueIds = [...new Set(userIds)].filter((id) => id.length > 0);
  if (uniqueIds.length === 0) return { ok: true, recipients: 0, emails: 0 };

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
      return { ok: false, recipients: 0, emails: 0 };
    }

    const memberIds = (members ?? []).map((member) => member.user_id);
    if (memberIds.length === 0) return { ok: true, recipients: 0, emails: 0 };

    const settings = await loadSettings(admin, memberIds, payload.type);
    const inAppIds: string[] = [];
    let emailIds: string[] = [];
    for (const userId of memberIds) {
      const channels = resolveNotificationChannels(settings.get(userId), payload.type);
      if (channels.inApp) inAppIds.push(userId);
      if (channels.email && payload.email === true) emailIds.push(userId);
    }

    const title = payload.title.slice(0, MAX_TITLE_LENGTH);
    const body = payload.body ? payload.body.slice(0, MAX_BODY_LENGTH) : null;
    const actionUrl =
      payload.actionUrl && isRelativeAppPath(payload.actionUrl) ? payload.actionUrl : null;
    const dedupeKey = payload.dedupeKey || null;

    const created = new Set<string>();
    if (inAppIds.length > 0) {
      const rows = inAppIds.map((userId) => ({
        workspace_id: payload.workspaceId,
        user_id: userId,
        type: payload.type,
        severity: payload.severity ?? "info",
        title,
        body,
        entity_type: payload.entityType ?? null,
        entity_id: payload.entityId ?? null,
        action_url: actionUrl,
        dedupe_key: dedupeKey,
      }));

      // With `ignoreDuplicates`, only the rows this call created come back.
      const { data: written, error } = dedupeKey
        ? await admin
            .from("notifications")
            .upsert(rows, { onConflict: "user_id,dedupe_key", ignoreDuplicates: true })
            .select("user_id")
        : await admin.from("notifications").insert(rows).select("user_id");

      if (error) {
        logger.error("Notification could not be written", {
          type: payload.type,
          workspaceId: payload.workspaceId,
          code: error.code,
          reason: error.message,
        });
        return { ok: false, recipients: 0, emails: 0 };
      }

      for (const row of written ?? []) created.add(row.user_id);
    }
    // Deduplicated: only a row created by this call proves the email was not sent before.
    if (dedupeKey) emailIds = emailIds.filter((userId) => created.has(userId));

    const emails =
      emailIds.length > 0
        ? await sendNotificationEmails(admin, emailIds, { type: payload.type, title, body, actionUrl })
        : 0;

    return { ok: true, recipients: inAppIds.length, emails };
  } catch (error) {
    logger.error("Notification could not be written", { type: payload.type, error });
    return { ok: false, recipients: 0, emails: 0 };
  }
}

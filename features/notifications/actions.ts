"use server";

import { refresh } from "next/cache";
import { z } from "zod";

import { getSession } from "@/lib/dal/session";
import { authorizeAction } from "@/lib/dal/workspace";
import { logger } from "@/lib/logger";
import { fail, ok, type ActionResult } from "@/lib/utils/result";

import { markAllNotificationsReadSchema, markNotificationReadSchema } from "./schemas";

/*
 * Both actions change only the caller's own rows, and only `read_at` (the one
 * column the `authenticated` role may update). The user-session client is used,
 * so the `notifications_update_own` policy applies as well as the filters here.
 * Reading a notification is not an audited event (docs/SECURITY_ARCHITECTURE.md).
 */

function validationError(error: z.ZodError): ActionResult<never> {
  return fail("VALIDATION", "Check the request and try again.", {
    fieldErrors: z.flattenError(error).fieldErrors,
  });
}

/** Marks one of the caller's notifications as read. Already-read rows are left as they are. */
export async function markNotificationReadAction(input: unknown): Promise<ActionResult> {
  const session = await getSession();
  if (!session) return fail("UNAUTHENTICATED", "Sign in to continue.");

  const parsed = markNotificationReadSchema.safeParse(input);
  if (!parsed.success) return validationError(parsed.error);

  const auth = await authorizeAction(parsed.data.workspaceSlug, "workspace.read");
  if (!auth.ok) return auth;
  const { user, workspace, supabase } = auth.ctx;

  const { error } = await supabase
    .from("notifications")
    .update({ read_at: new Date().toISOString() })
    .eq("id", parsed.data.notificationId)
    .eq("workspace_id", workspace.id)
    .eq("user_id", user.id)
    .is("read_at", null);

  if (error) {
    logger.error("Mark notification read failed", { code: error.code, message: error.message });
    return fail("INTERNAL", "The notification could not be marked as read. Try again.");
  }

  refresh();
  return ok();
}

/** Marks every unread notification of the caller in this workspace as read. */
export async function markAllNotificationsReadAction(input: unknown): Promise<ActionResult> {
  const session = await getSession();
  if (!session) return fail("UNAUTHENTICATED", "Sign in to continue.");

  const parsed = markAllNotificationsReadSchema.safeParse(input);
  if (!parsed.success) return validationError(parsed.error);

  const auth = await authorizeAction(parsed.data.workspaceSlug, "workspace.read");
  if (!auth.ok) return auth;
  const { user, workspace, supabase } = auth.ctx;

  const { error } = await supabase
    .from("notifications")
    .update({ read_at: new Date().toISOString() })
    .eq("workspace_id", workspace.id)
    .eq("user_id", user.id)
    .is("read_at", null);

  if (error) {
    logger.error("Mark all notifications read failed", {
      code: error.code,
      message: error.message,
    });
    return fail("INTERNAL", "The notifications could not be marked as read. Try again.");
  }

  refresh();
  return ok();
}

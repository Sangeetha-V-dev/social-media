"use server";

import { internalFailure, validationFailure } from "@/features/workspaces/action-helpers";
import { logActivity } from "@/lib/audit/log";
import { getSession } from "@/lib/dal/session";
import { logger } from "@/lib/logger";
import { createClient } from "@/lib/supabase/server";
import { fail, ok, type ActionResult } from "@/lib/utils/result";

import {
  changePasswordSchema,
  parseNotificationSettings,
  serializeNotificationSettings,
  updateNotificationSettingsSchema,
  type NotificationSettings,
} from "./schemas";

/**
 * Account-level settings actions. Like the profile actions they have no workspace and no
 * permission step: a user changes only their own account. The row id always comes from
 * the verified session, never from the input.
 */

/** Saves the caller's notification preferences to their own profile row. */
export async function updateNotificationSettingsAction(
  input: unknown,
): Promise<ActionResult<NotificationSettings>> {
  const user = await getSession();
  if (!user) return fail("UNAUTHENTICATED", "Sign in to continue.");

  const parsed = updateNotificationSettingsSchema.safeParse(input);
  if (!parsed.success) {
    return validationFailure(parsed.error, "The preferences could not be read. Reload and try again.");
  }

  const supabase = await createClient();
  const { data, error } = await supabase
    .from("profiles")
    .update({ notification_settings: serializeNotificationSettings(parsed.data.settings) })
    .eq("id", user.id)
    .select("notification_settings")
    .maybeSingle();

  if (error) return internalFailure("Notification settings update failed", error);
  if (!data) return fail("NOT_FOUND", "Your profile could not be found. Sign out and sign in again.");

  return ok(parseNotificationSettings(data.notification_settings));
}

type AuthErrorLike = { code?: string; status?: number; name?: string };

/**
 * Sets a new password for the signed-in user and ends their sessions on other devices.
 * The current session stays signed in. Never logs the password.
 */
export async function changePasswordAction(input: unknown): Promise<ActionResult> {
  const user = await getSession();
  if (!user) return fail("UNAUTHENTICATED", "Sign in to continue.");

  const parsed = changePasswordSchema.safeParse(input);
  if (!parsed.success) return validationFailure(parsed.error);

  const supabase = await createClient();
  const { error } = await supabase.auth.updateUser({ password: parsed.data.password });

  if (error) {
    const authError: AuthErrorLike = error;
    logger.warn("auth.password_change_failed", {
      errorCode: authError.code,
      status: authError.status,
      errorName: authError.name,
    });
    if (authError.code === "same_password") {
      return fail("VALIDATION", "Check the highlighted fields and try again.", {
        fieldErrors: { password: ["Choose a password you have not used for this account."] },
      });
    }
    if (authError.code === "weak_password") {
      return fail("VALIDATION", "Check the highlighted fields and try again.", {
        fieldErrors: {
          password: ["This password is too easy to guess or has appeared in a data leak. Choose another."],
        },
      });
    }
    if (authError.code === "reauthentication_needed" || authError.code === "session_not_found") {
      return fail("UNAUTHENTICATED", "Sign out, sign in again and then change the password.");
    }
    if (authError.status === 429) {
      return fail("RATE_LIMITED", "Too many attempts. Wait a minute and try again.");
    }
    if (authError.status === 401 || authError.status === 403) {
      return fail("UNAUTHENTICATED", "Sign in again to change the password.");
    }
    return fail("INTERNAL", "Something went wrong on our side. Try again in a moment.");
  }

  // A changed password ends every other session of this account.
  const { error: signOutError } = await supabase.auth.signOut({ scope: "others" });
  if (signOutError) {
    const authError: AuthErrorLike = signOutError;
    logger.warn("auth.sign_out_others_failed", { errorCode: authError.code, status: authError.status });
  }

  // Account-level entry: it belongs to no workspace.
  await logActivity(
    { workspaceId: null, actorId: user.id, actorType: "user" },
    "auth.password_changed",
    { type: "profile", id: user.id },
    { other_sessions_ended: !signOutError },
  );

  return ok();
}

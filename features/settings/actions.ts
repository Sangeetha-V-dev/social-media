"use server";

import { internalFailure, validationFailure } from "@/features/workspaces/action-helpers";
import { logActivity } from "@/lib/audit/log";
import { getSession } from "@/lib/dal/session";
import { logger } from "@/lib/logger";
import { rateLimit } from "@/lib/security/rate-limit";
import { createClient, createPasswordCheckClient } from "@/lib/supabase/server";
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

const WRONG_CURRENT_PASSWORD = "The current password is not correct.";

/**
 * Checks the current password by signing in with it on a separate client that keeps no
 * session, so the cookies of the caller's own session are untouched. The email is the one
 * of the verified session, never one from the input. The session the check creates is
 * signed out again at once.
 */
async function verifyCurrentPassword(email: string, currentPassword: string): Promise<ActionResult> {
  const verifier = createPasswordCheckClient();
  const { error } = await verifier.auth.signInWithPassword({ email, password: currentPassword });

  if (error) {
    const authError: AuthErrorLike = error;
    logger.warn("auth.password_reauthentication_failed", {
      errorCode: authError.code,
      status: authError.status,
      errorName: authError.name,
    });
    if (authError.status === 429) {
      return fail("RATE_LIMITED", "Too many attempts. Wait a minute and try again.");
    }
    if (authError.code === "invalid_credentials" || authError.status === 400) {
      return fail("VALIDATION", "Check the highlighted fields and try again.", {
        fieldErrors: { currentPassword: [WRONG_CURRENT_PASSWORD] },
      });
    }
    return fail("INTERNAL", "Something went wrong on our side. Try again in a moment.");
  }

  const { error: signOutError } = await verifier.auth.signOut({ scope: "local" });
  if (signOutError) {
    const authError: AuthErrorLike = signOutError;
    // Not fatal: the password change below ends every other session anyway.
    logger.warn("auth.password_check_session_not_closed", { errorCode: authError.code, status: authError.status });
  }
  return ok();
}

/**
 * Sets a new password for the signed-in user and ends their sessions on other devices.
 * The current password is required and verified first, so a session that somebody else got
 * hold of cannot be turned into a lasting takeover of the account. The current session
 * stays signed in. Never logs a password.
 *
 * (The recovery flow, `updatePasswordAction` in features/auth, is reached from an emailed
 * link and asks for no current password: the person does not know it.)
 */
export async function changePasswordAction(input: unknown): Promise<ActionResult> {
  const user = await getSession();
  if (!user) return fail("UNAUTHENTICATED", "Sign in to continue.");

  const parsed = changePasswordSchema.safeParse(input);
  if (!parsed.success) return validationFailure(parsed.error);

  if (!user.email) {
    return fail(
      "CONFLICT",
      "This account has no email address to check a password against. Use “Forgot password” on the sign-in page to set one.",
    );
  }

  // Counted only for a request that really tries a password (a form mistake is not a try).
  const limit = await rateLimit("passwordChange", user.id);
  if (!limit.allowed) {
    const minutes = Math.max(1, Math.ceil(limit.retryAfterSeconds / 60));
    return fail(
      "RATE_LIMITED",
      `Too many attempts. Try again in about ${minutes} ${minutes === 1 ? "minute" : "minutes"}.`,
      { retryAfterSeconds: limit.retryAfterSeconds },
    );
  }

  const verified = await verifyCurrentPassword(user.email, parsed.data.currentPassword);
  if (!verified.ok) return verified;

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

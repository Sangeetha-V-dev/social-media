"use server";

import type { Route } from "next";
import { redirect } from "next/navigation";
import { z } from "zod";

import { clientEnv } from "@/config/env.client";
import { logActivity } from "@/lib/audit/log";
import { routes } from "@/lib/constants/routes";
import { getSession } from "@/lib/dal/session";
import { logger } from "@/lib/logger";
import { isSafeRedirectPath, safeRedirectPath } from "@/lib/security/safe-redirect";
import { createClient } from "@/lib/supabase/server";
import { fail, ok, type ActionResult } from "@/lib/utils/result";

import {
  oauthSignInSchema,
  requestPasswordResetSchema,
  resendVerificationSchema,
  signInSchema,
  signUpSchema,
  updatePasswordSchema,
} from "./schemas";
import { AUTH_MESSAGES, type AuthFormState } from "./types";

/**
 * Account-level Server Actions (docs/API_DOCUMENTATION.md 4.1). They have no
 * workspace and no permission step: the caller is signed out, or acts on their
 * own account. Every one is a public endpoint and validates its input with Zod.
 *
 * Nothing here logs an email address, a password or a token: only error codes.
 */

type AuthErrorLike = { code?: string; status?: number; name?: string };

/** Where every email link comes back to (docs/PROJECT_ARCHITECTURE.md 4.2). */
function confirmUrl(): string {
  return `${clientEnv.NEXT_PUBLIC_APP_URL}/auth/confirm`;
}

/**
 * Typed routes: `redirect()` only takes a path the compiler knows. A `next` value is
 * request input, so it becomes a route only by passing the redirect validation
 * (a runtime check that narrows the type; not a cast).
 */
function isInternalRoute(path: string): path is Route {
  return isSafeRedirectPath(path);
}

/** The provider's authorisation page: an absolute http(s) URL returned by Supabase Auth. */
function isHttpUrl(value: string): value is `http:${string}` | `https:${string}` {
  try {
    const { protocol } = new URL(value);
    return protocol === "https:" || protocol === "http:";
  } catch {
    return false;
  }
}

/** String form fields only; a missing, empty-optional or file value becomes `undefined`. */
function readFields(
  formData: FormData,
  required: readonly string[],
  optional: readonly string[] = [],
): Record<string, string | undefined> {
  const values: Record<string, string | undefined> = {};
  for (const name of required) {
    const value = formData.get(name);
    values[name] = typeof value === "string" ? value : undefined;
  }
  for (const name of optional) {
    const value = formData.get(name);
    values[name] = typeof value === "string" && value !== "" ? value : undefined;
  }
  return values;
}

function validationFailure<T = void>(error: z.ZodError): ActionResult<T> {
  const fieldErrors: Record<string, string[]> = {};
  for (const [field, messages] of Object.entries(z.flattenError(error).fieldErrors)) {
    if (Array.isArray(messages) && messages.length > 0) fieldErrors[field] = messages;
  }
  return fail("VALIDATION", AUTH_MESSAGES.validation, { fieldErrors });
}

function logAuthError(event: string, error: AuthErrorLike): void {
  logger.warn(event, { errorCode: error.code, status: error.status, errorName: error.name });
}

/** Too many requests from this client. Says nothing about any particular address. */
function isRequestRateLimit(error: AuthErrorLike): boolean {
  return error.status === 429 && error.code !== "over_email_send_rate_limit";
}

function isServerFailure(error: AuthErrorLike): boolean {
  return error.status === undefined || error.status === 0 || error.status >= 500;
}

/**
 * Creates an account and always ends on the "check your inbox" screen, whether or
 * not the address already has an account.
 */
export async function signUpAction(
  _prevState: AuthFormState,
  formData: FormData,
): Promise<ActionResult> {
  const parsed = signUpSchema.safeParse(
    readFields(formData, ["fullName", "email", "password"], ["captchaToken"]),
  );
  if (!parsed.success) return validationFailure(parsed.error);
  const { email, password, fullName, captchaToken } = parsed.data;

  const supabase = await createClient();
  const { error } = await supabase.auth.signUp({
    email,
    password,
    options: {
      emailRedirectTo: confirmUrl(),
      data: { full_name: fullName },
      captchaToken,
    },
  });

  if (error) {
    logAuthError("auth.sign_up_failed", error);
    // These three do not depend on whether the address is registered.
    if (error.code === "weak_password") {
      return fail("VALIDATION", AUTH_MESSAGES.validation, {
        fieldErrors: { password: [AUTH_MESSAGES.weakPassword] },
      });
    }
    if (isRequestRateLimit(error)) return fail("RATE_LIMITED", AUTH_MESSAGES.rateLimited);
    if (isServerFailure(error)) return fail("INTERNAL", AUTH_MESSAGES.unexpected);
    // Anything else (for example the per-address email interval) could describe the
    // address, so it gets the same screen as a success.
  }

  redirect(routes.verifyEmail({ email }));
}

/** Signs in with email and password. Every refusal has the same message. */
export async function signInAction(
  _prevState: AuthFormState,
  formData: FormData,
): Promise<ActionResult> {
  const parsed = signInSchema.safeParse(
    readFields(formData, ["email", "password"], ["captchaToken", "next"]),
  );
  if (!parsed.success) return validationFailure(parsed.error);
  const { email, password, captchaToken, next } = parsed.data;

  const supabase = await createClient();
  const { error } = await supabase.auth.signInWithPassword({
    email,
    password,
    options: { captchaToken },
  });

  if (error) {
    logAuthError("auth.sign_in_failed", error);
    if (isRequestRateLimit(error)) return fail("RATE_LIMITED", AUTH_MESSAGES.rateLimited);
    if (isServerFailure(error)) return fail("INTERNAL", AUTH_MESSAGES.unexpected);
    return fail("UNAUTHENTICATED", AUTH_MESSAGES.invalidCredentials);
  }

  redirect(next !== undefined && isInternalRoute(next) ? next : routes.workspaces());
}

/** Starts an OAuth login. Only for providers listed in `NEXT_PUBLIC_AUTH_PROVIDERS`. */
export async function signInWithOAuthAction(formData: FormData): Promise<void> {
  const parsed = oauthSignInSchema.safeParse(readFields(formData, ["provider"], ["next"]));
  const provider = parsed.success ? parsed.data.provider : null;
  if (!parsed.success || !provider || !clientEnv.NEXT_PUBLIC_AUTH_PROVIDERS.includes(provider)) {
    redirect(routes.login({ error: "oauth_failed" }));
  }

  const callback = new URL("/auth/callback", clientEnv.NEXT_PUBLIC_APP_URL);
  const next = safeRedirectPath(parsed.data.next, "");
  if (next) callback.searchParams.set("next", next);

  const supabase = await createClient();
  const { data, error } = await supabase.auth.signInWithOAuth({
    provider,
    options: { redirectTo: callback.toString() },
  });

  if (error || !data.url || !isHttpUrl(data.url)) {
    if (error) logAuthError("auth.oauth_start_failed", error);
    redirect(routes.login({ error: "oauth_failed" }));
  }

  redirect(data.url);
}

/** Sends a reset link when the address has an account. The answer is always the same. */
export async function requestPasswordResetAction(
  _prevState: AuthFormState,
  formData: FormData,
): Promise<ActionResult> {
  const parsed = requestPasswordResetSchema.safeParse(
    readFields(formData, ["email"], ["captchaToken"]),
  );
  if (!parsed.success) return validationFailure(parsed.error);

  const supabase = await createClient();
  const { error } = await supabase.auth.resetPasswordForEmail(parsed.data.email, {
    redirectTo: confirmUrl(),
    captchaToken: parsed.data.captchaToken,
  });
  // The outcome is deliberately not reported to the caller.
  if (error) logAuthError("auth.password_reset_request_failed", error);

  return ok();
}

/** Sends the confirmation email again. The answer is always the same. */
export async function resendVerificationAction(
  _prevState: AuthFormState,
  formData: FormData,
): Promise<ActionResult> {
  const parsed = resendVerificationSchema.safeParse(readFields(formData, ["email"]));
  if (!parsed.success) return validationFailure(parsed.error);

  const supabase = await createClient();
  const { error } = await supabase.auth.resend({
    type: "signup",
    email: parsed.data.email,
    options: { emailRedirectTo: confirmUrl() },
  });
  if (error) logAuthError("auth.resend_verification_failed", error);

  return ok();
}

/**
 * Sets a new password for the signed-in user: either a recovery session opened by
 * the reset link, or a normal session.
 */
export async function updatePasswordAction(
  _prevState: AuthFormState,
  formData: FormData,
): Promise<ActionResult> {
  const session = await getSession();
  if (!session) return fail("UNAUTHENTICATED", AUTH_MESSAGES.resetSessionMissing);

  const parsed = updatePasswordSchema.safeParse(readFields(formData, ["password"]));
  if (!parsed.success) return validationFailure(parsed.error);

  const supabase = await createClient();
  const { error } = await supabase.auth.updateUser({ password: parsed.data.password });

  if (error) {
    logAuthError("auth.password_update_failed", error);
    if (error.code === "same_password") {
      return fail("VALIDATION", AUTH_MESSAGES.validation, {
        fieldErrors: { password: [AUTH_MESSAGES.samePassword] },
      });
    }
    if (error.code === "weak_password") {
      return fail("VALIDATION", AUTH_MESSAGES.validation, {
        fieldErrors: { password: [AUTH_MESSAGES.weakPassword] },
      });
    }
    if (isRequestRateLimit(error)) return fail("RATE_LIMITED", AUTH_MESSAGES.rateLimited);
    if (error.status === 401 || error.status === 403) {
      return fail("UNAUTHENTICATED", AUTH_MESSAGES.resetSessionMissing);
    }
    return fail("INTERNAL", AUTH_MESSAGES.unexpected);
  }

  // A changed password ends every other session of this account.
  const { error: signOutError } = await supabase.auth.signOut({ scope: "others" });
  if (signOutError) logAuthError("auth.sign_out_others_failed", signOutError);

  logger.info("auth.password_updated", { userId: session.id });
  // Account-level entry, like the one of the settings page: it belongs to no workspace.
  await logActivity(
    { workspaceId: null, actorId: session.id, actorType: "user" },
    "auth.password_changed",
    { type: "profile", id: session.id },
    { via: "reset_link", other_sessions_ended: !signOutError },
  );
  redirect(routes.workspaces());
}

/**
 * Signs out and goes to /login. Works as `<form action={signOutAction}>`; a form
 * field `scope=global` ends the sessions on every device.
 */
export async function signOutAction(formData?: FormData): Promise<void> {
  const scope =
    formData instanceof FormData && formData.get("scope") === "global" ? "global" : "local";

  const supabase = await createClient();
  const { error } = await supabase.auth.signOut({ scope });
  if (error) logAuthError("auth.sign_out_failed", error);

  redirect(routes.login());
}

import type { ActionResult } from "@/lib/utils/result";

import type { OAuthProvider } from "./schemas";

/**
 * State of an auth form driven by `useActionState`: `null` before the first
 * submit, then the result of the last Server Action call.
 */
export type AuthFormState<T = void> = ActionResult<T> | null;

/**
 * Text shown to people by the auth flows. One place, so the wording that must stay
 * identical for every outcome (no account enumeration) cannot drift apart.
 */
export const AUTH_MESSAGES = {
  /** Every failed sign-in: wrong password, unknown address, unconfirmed address. */
  invalidCredentials:
    "Email or password is incorrect. If you have just registered, confirm your email first.",
  /** Every password reset request with a valid address, whether or not an account exists. */
  resetRequested:
    "If an account exists for that address, we have sent a link to reset the password. The link works once and expires soon.",
  /** Every "send again" request on the check-your-inbox screen. */
  verificationResent:
    "If that address still needs to be confirmed, we have sent a new link. Check your inbox and your spam folder.",
  validation: "Check the highlighted fields and try again.",
  rateLimited: "Too many attempts. Wait a minute and try again.",
  unexpected: "Something went wrong on our side. Try again in a moment.",
  resetSessionMissing: "This reset link is no longer valid. Request a new one.",
  samePassword: "Choose a password that is different from your current one.",
  weakPassword: "This password is too easy to guess. Choose a stronger one.",
} as const;

/** `?error=` codes the login page understands. Anything else is ignored. */
export const LOGIN_ERROR_MESSAGES: Readonly<Record<string, string>> = {
  link_invalid: "That link is invalid or has expired. Sign in, or request a new link.",
  oauth_failed:
    "We could not sign you in with that provider. Try again or use your email and password.",
};

/** `?message=` codes the login page understands. Anything else is ignored. */
export const LOGIN_NOTICE_MESSAGES: Readonly<Record<string, string>> = {
  signed_out: "You have signed out.",
  password_updated: "Your password was changed. Sign in with the new password.",
};

/** Display names of the OAuth login providers that have a button. */
export const OAUTH_PROVIDER_LABELS: Readonly<Record<OAuthProvider, string>> = {
  google: "Google",
  github: "GitHub",
  azure: "Microsoft",
  apple: "Apple",
  facebook: "Facebook",
  linkedin_oidc: "LinkedIn",
};

// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
  class RedirectSignal extends Error {
    constructor(readonly url: string) {
      super(`redirect:${url}`);
    }
  }
  return {
    RedirectSignal,
    auth: {
      signUp: vi.fn(),
      signInWithPassword: vi.fn(),
      signInWithOAuth: vi.fn(),
      resetPasswordForEmail: vi.fn(),
      resend: vi.fn(),
      updateUser: vi.fn(),
      signOut: vi.fn(),
    },
    createClient: vi.fn(),
    getSession: vi.fn(),
    logActivity: vi.fn(),
    redirect: vi.fn(),
    logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
  };
});

vi.mock("next/navigation", () => ({ redirect: mocks.redirect }));
vi.mock("@/lib/supabase/server", () => ({ createClient: mocks.createClient }));
vi.mock("@/lib/dal/session", () => ({ getSession: mocks.getSession }));
vi.mock("@/lib/logger", () => ({ logger: mocks.logger }));
vi.mock("@/lib/audit/log", () => ({ logActivity: mocks.logActivity }));

import {
  requestPasswordResetAction,
  resendVerificationAction,
  signInAction,
  signInWithOAuthAction,
  signOutAction,
  signUpAction,
  updatePasswordAction,
} from "./actions";
import { AUTH_MESSAGES } from "./types";

const { auth } = mocks;
const PASSWORD = "a-Very-secret-passw0rd";

function form(fields: Record<string, string>): FormData {
  const data = new FormData();
  for (const [name, value] of Object.entries(fields)) data.set(name, value);
  return data;
}

function authError(code: string, status: number) {
  return { name: "AuthApiError", message: `supabase says ${code}`, code, status };
}

/** Runs an action and reports either its result or the redirect it performed. */
async function run<T>(action: () => Promise<T>): Promise<{ result?: T; redirectedTo?: string }> {
  try {
    return { result: await action() };
  } catch (error) {
    if (error instanceof mocks.RedirectSignal) return { redirectedTo: error.url };
    throw error;
  }
}

function loggedText(): string {
  return JSON.stringify(
    [mocks.logger.debug, mocks.logger.info, mocks.logger.warn, mocks.logger.error].map(
      (fn) => fn.mock.calls,
    ),
  );
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.redirect.mockImplementation((url: string) => {
    throw new mocks.RedirectSignal(url);
  });
  mocks.createClient.mockResolvedValue({ auth });
  mocks.getSession.mockResolvedValue({ id: "user-1", email: "ada@example.com", aal: "aal1" });
  auth.signUp.mockResolvedValue({ data: { user: { id: "u" }, session: null }, error: null });
  auth.signInWithPassword.mockResolvedValue({ data: { user: {}, session: {} }, error: null });
  auth.signInWithOAuth.mockResolvedValue({
    data: { provider: "google", url: "https://accounts.example/o/oauth" },
    error: null,
  });
  auth.resetPasswordForEmail.mockResolvedValue({ data: {}, error: null });
  auth.resend.mockResolvedValue({ data: {}, error: null });
  auth.updateUser.mockResolvedValue({ data: { user: {} }, error: null });
  auth.signOut.mockResolvedValue({ error: null });
});

describe("signUpAction", () => {
  const valid = { fullName: "Ada Lovelace", email: "Ada@Example.com", password: PASSWORD };

  it("returns field errors for invalid input and does not call Supabase", async () => {
    const { result } = await run(() =>
      signUpAction(null, form({ fullName: "", email: "nope", password: "short" })),
    );

    expect(result).toMatchObject({ ok: false, error: { code: "VALIDATION" } });
    const fieldErrors = result && !result.ok ? result.error.fieldErrors : undefined;
    expect(Object.keys(fieldErrors ?? {}).sort()).toEqual(["email", "fullName", "password"]);
    expect(fieldErrors?.password?.[0]).toBe("Use at least 10 characters");
    expect(mocks.createClient).not.toHaveBeenCalled();
  });

  it("rejects a missing form field instead of throwing", async () => {
    const { result } = await run(() => signUpAction(null, new FormData()));
    expect(result).toMatchObject({ ok: false, error: { code: "VALIDATION" } });
  });

  it("signs up and ends on the check-your-inbox screen", async () => {
    const { redirectedTo } = await run(() => signUpAction(null, form(valid)));

    expect(redirectedTo).toBe("/verify-email?email=ada%40example.com");
    expect(auth.signUp).toHaveBeenCalledWith({
      email: "ada@example.com",
      password: PASSWORD,
      options: {
        emailRedirectTo: "http://localhost:3000/auth/confirm",
        data: { full_name: "Ada Lovelace" },
        captchaToken: undefined,
      },
    });
  });

  it.each([
    ["an address that already exists", authError("user_already_exists", 422)],
    ["an address that already exists (older code)", authError("email_exists", 422)],
    ["the per-address email interval", authError("over_email_send_rate_limit", 429)],
    ["an address Supabase refuses", authError("email_address_invalid", 400)],
  ])("ends on the same screen for %s", async (_label, error) => {
    auth.signUp.mockResolvedValue({ data: { user: null, session: null }, error });

    const { redirectedTo, result } = await run(() => signUpAction(null, form(valid)));

    expect(result).toBeUndefined();
    expect(redirectedTo).toBe("/verify-email?email=ada%40example.com");
  });

  it("reports a request rate limit, which does not depend on the address", async () => {
    auth.signUp.mockResolvedValue({
      data: { user: null, session: null },
      error: authError("over_request_rate_limit", 429),
    });

    const { result } = await run(() => signUpAction(null, form(valid)));

    expect(result).toEqual({
      ok: false,
      error: { code: "RATE_LIMITED", message: AUTH_MESSAGES.rateLimited },
    });
  });

  it("reports a weak password on the password field", async () => {
    auth.signUp.mockResolvedValue({
      data: { user: null, session: null },
      error: authError("weak_password", 422),
    });

    const { result } = await run(() => signUpAction(null, form(valid)));

    expect(result).toMatchObject({
      ok: false,
      error: { code: "VALIDATION", fieldErrors: { password: [AUTH_MESSAGES.weakPassword] } },
    });
  });

  it("does not claim an email was sent when the auth server is unreachable", async () => {
    auth.signUp.mockResolvedValue({
      data: { user: null, session: null },
      error: { name: "AuthRetryableFetchError", message: "fetch failed", status: 0 },
    });

    const { result } = await run(() => signUpAction(null, form(valid)));

    expect(result).toEqual({
      ok: false,
      error: { code: "INTERNAL", message: AUTH_MESSAGES.unexpected },
    });
  });

  it("never logs the email address or the password", async () => {
    auth.signUp.mockResolvedValue({
      data: { user: null, session: null },
      error: authError("user_already_exists", 422),
    });

    await run(() => signUpAction(null, form(valid)));

    expect(mocks.logger.warn).toHaveBeenCalled();
    expect(loggedText()).not.toContain(PASSWORD);
    expect(loggedText().toLowerCase()).not.toContain("ada@example.com");
  });
});

describe("signInAction", () => {
  const valid = { email: "ada@example.com", password: PASSWORD };

  it("returns field errors for invalid input and does not call Supabase", async () => {
    const { result } = await run(() => signInAction(null, form({ email: "nope", password: "" })));

    expect(result).toMatchObject({
      ok: false,
      error: {
        code: "VALIDATION",
        fieldErrors: { email: ["Enter a valid email address"], password: ["Enter your password"] },
      },
    });
    expect(mocks.createClient).not.toHaveBeenCalled();
  });

  it("uses one generic message for every refused sign-in", async () => {
    const results = [];
    for (const error of [
      authError("invalid_credentials", 400),
      authError("email_not_confirmed", 400),
      authError("user_not_found", 404),
      authError("user_banned", 403),
    ]) {
      auth.signInWithPassword.mockResolvedValue({ data: { user: null, session: null }, error });
      results.push((await run(() => signInAction(null, form(valid)))).result);
    }

    for (const result of results) {
      expect(result).toEqual({
        ok: false,
        error: { code: "UNAUTHENTICATED", message: AUTH_MESSAGES.invalidCredentials },
      });
    }
    expect(mocks.redirect).not.toHaveBeenCalled();
  });

  it("reports a rate limit separately", async () => {
    auth.signInWithPassword.mockResolvedValue({
      data: { user: null, session: null },
      error: authError("over_request_rate_limit", 429),
    });

    const { result } = await run(() => signInAction(null, form(valid)));

    expect(result).toMatchObject({ ok: false, error: { code: "RATE_LIMITED" } });
  });

  it("redirects to /workspaces by default", async () => {
    const { redirectedTo } = await run(() =>
      signInAction(null, form({ ...valid, email: " ADA@example.com " })),
    );

    expect(redirectedTo).toBe("/workspaces");
    expect(auth.signInWithPassword).toHaveBeenCalledWith({
      email: "ada@example.com",
      password: PASSWORD,
      options: { captchaToken: undefined },
    });
  });

  it("returns to a safe relative `next` path", async () => {
    const { redirectedTo } = await run(() =>
      signInAction(null, form({ ...valid, next: "/w/acme/posts?status=draft" })),
    );

    expect(redirectedTo).toBe("/w/acme/posts?status=draft");
  });

  it.each([
    "https://evil.example/",
    "//evil.example",
    "/\\evil.example",
    "javascript:alert(1)",
    "w/acme",
    "/\t/evil.example",
  ])("ignores the unsafe `next` value %j", async (next) => {
    const { redirectedTo } = await run(() => signInAction(null, form({ ...valid, next })));

    expect(redirectedTo).toBe("/workspaces");
  });

  it("never logs the email address or the password", async () => {
    auth.signInWithPassword.mockResolvedValue({
      data: { user: null, session: null },
      error: authError("invalid_credentials", 400),
    });

    await run(() => signInAction(null, form(valid)));

    expect(mocks.logger.warn).toHaveBeenCalled();
    expect(loggedText()).not.toContain(PASSWORD);
    expect(loggedText()).not.toContain("ada@example.com");
  });
});

describe("signInWithOAuthAction", () => {
  it("refuses a provider that is not configured", async () => {
    // NEXT_PUBLIC_AUTH_PROVIDERS is empty in the test environment.
    const { redirectedTo } = await run(() => signInWithOAuthAction(form({ provider: "google" })));

    expect(redirectedTo).toBe("/login?error=oauth_failed");
    expect(auth.signInWithOAuth).not.toHaveBeenCalled();
  });

  it("refuses an unknown provider", async () => {
    const { redirectedTo } = await run(() => signInWithOAuthAction(form({ provider: "myspace" })));

    expect(redirectedTo).toBe("/login?error=oauth_failed");
    expect(auth.signInWithOAuth).not.toHaveBeenCalled();
  });
});

describe("requestPasswordResetAction", () => {
  it("returns a field error for an invalid address", async () => {
    const { result } = await run(() => requestPasswordResetAction(null, form({ email: "nope" })));

    expect(result).toMatchObject({
      ok: false,
      error: { code: "VALIDATION", fieldErrors: { email: ["Enter a valid email address"] } },
    });
    expect(auth.resetPasswordForEmail).not.toHaveBeenCalled();
  });

  it("sends the link back through /auth/confirm", async () => {
    const { result } = await run(() =>
      requestPasswordResetAction(null, form({ email: "Ada@example.com" })),
    );

    expect(result).toEqual({ ok: true, data: undefined });
    expect(auth.resetPasswordForEmail).toHaveBeenCalledWith("ada@example.com", {
      redirectTo: "http://localhost:3000/auth/confirm",
      captchaToken: undefined,
    });
  });

  it("answers the same whatever Supabase says", async () => {
    const answers = [];
    for (const error of [
      null,
      authError("user_not_found", 404),
      authError("over_email_send_rate_limit", 429),
      authError("unexpected_failure", 500),
    ]) {
      auth.resetPasswordForEmail.mockResolvedValue({ data: error ? null : {}, error });
      answers.push(
        (await run(() => requestPasswordResetAction(null, form({ email: "ada@example.com" }))))
          .result,
      );
    }

    for (const answer of answers) expect(answer).toEqual({ ok: true, data: undefined });
  });
});

describe("resendVerificationAction", () => {
  it("answers the same whether or not an email was sent", async () => {
    const first = await run(() => resendVerificationAction(null, form({ email: "a@example.com" })));
    auth.resend.mockResolvedValue({ data: null, error: authError("user_not_found", 404) });
    const second = await run(() =>
      resendVerificationAction(null, form({ email: "a@example.com" })),
    );

    expect(first.result).toEqual({ ok: true, data: undefined });
    expect(second.result).toEqual(first.result);
    expect(auth.resend).toHaveBeenCalledWith({
      type: "signup",
      email: "a@example.com",
      options: { emailRedirectTo: "http://localhost:3000/auth/confirm" },
    });
  });

  it("validates the address", async () => {
    const { result } = await run(() => resendVerificationAction(null, form({ email: "x" })));
    expect(result).toMatchObject({ ok: false, error: { code: "VALIDATION" } });
    expect(auth.resend).not.toHaveBeenCalled();
  });
});

describe("updatePasswordAction", () => {
  it("refuses a caller without a session", async () => {
    mocks.getSession.mockResolvedValue(null);

    const { result } = await run(() => updatePasswordAction(null, form({ password: PASSWORD })));

    expect(result).toEqual({
      ok: false,
      error: { code: "UNAUTHENTICATED", message: AUTH_MESSAGES.resetSessionMissing },
    });
    expect(auth.updateUser).not.toHaveBeenCalled();
  });

  it("returns a field error for a short password", async () => {
    const { result } = await run(() => updatePasswordAction(null, form({ password: "short" })));

    expect(result).toMatchObject({
      ok: false,
      error: { code: "VALIDATION", fieldErrors: { password: ["Use at least 10 characters"] } },
    });
    expect(auth.updateUser).not.toHaveBeenCalled();
  });

  it("saves the password, ends the other sessions and redirects", async () => {
    const { redirectedTo } = await run(() =>
      updatePasswordAction(null, form({ password: PASSWORD })),
    );

    expect(auth.updateUser).toHaveBeenCalledWith({ password: PASSWORD });
    expect(auth.signOut).toHaveBeenCalledWith({ scope: "others" });
    expect(redirectedTo).toBe("/workspaces");
    expect(loggedText()).not.toContain(PASSWORD);
    // An account-level audit entry (no workspace), without the password.
    expect(mocks.logActivity).toHaveBeenCalledWith(
      { workspaceId: null, actorId: "user-1", actorType: "user" },
      "auth.password_changed",
      { type: "profile", id: "user-1" },
      { via: "reset_link", other_sessions_ended: true },
    );
    expect(JSON.stringify(mocks.logActivity.mock.calls)).not.toContain(PASSWORD);
  });

  it("writes no audit entry when the password was not changed", async () => {
    auth.updateUser.mockResolvedValue({ error: { code: "weak_password", status: 422, name: "AuthWeakPasswordError", message: "weak" } });

    await run(() => updatePasswordAction(null, form({ password: PASSWORD })));

    expect(mocks.logActivity).not.toHaveBeenCalled();
  });

  it("explains a reused password on the field", async () => {
    auth.updateUser.mockResolvedValue({
      data: { user: null },
      error: authError("same_password", 422),
    });

    const { result } = await run(() => updatePasswordAction(null, form({ password: PASSWORD })));

    expect(result).toMatchObject({
      ok: false,
      error: { code: "VALIDATION", fieldErrors: { password: [AUTH_MESSAGES.samePassword] } },
    });
    expect(auth.signOut).not.toHaveBeenCalled();
  });

  it("treats an expired session reported by Supabase as unauthenticated", async () => {
    auth.updateUser.mockResolvedValue({
      data: { user: null },
      error: authError("session_not_found", 403),
    });

    const { result } = await run(() => updatePasswordAction(null, form({ password: PASSWORD })));

    expect(result).toMatchObject({ ok: false, error: { code: "UNAUTHENTICATED" } });
  });
});

describe("signOutAction", () => {
  it("signs out on this device and redirects to /login", async () => {
    const { redirectedTo } = await run(() => signOutAction());

    expect(auth.signOut).toHaveBeenCalledWith({ scope: "local" });
    expect(redirectedTo).toBe("/login");
  });

  it("works as a form action and supports the global scope", async () => {
    await run(() => signOutAction(new FormData()));
    expect(auth.signOut).toHaveBeenLastCalledWith({ scope: "local" });

    await run(() => signOutAction(form({ scope: "global" })));
    expect(auth.signOut).toHaveBeenLastCalledWith({ scope: "global" });
  });

  it("still redirects when Supabase reports an error", async () => {
    auth.signOut.mockResolvedValue({ error: authError("session_not_found", 403) });

    const { redirectedTo } = await run(() => signOutAction());

    expect(redirectedTo).toBe("/login");
  });
});

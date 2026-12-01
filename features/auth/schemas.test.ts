import { describe, expect, it } from "vitest";

import {
  callbackQuerySchema,
  confirmQuerySchema,
  oauthSignInSchema,
  requestPasswordResetSchema,
  signInSchema,
  signUpSchema,
  updatePasswordSchema,
} from "./schemas";

describe("signUpSchema", () => {
  const valid = { fullName: "Ada Lovelace", email: "ada@example.com", password: "long-enough-1" };

  it("accepts valid input and normalises the email and the name", () => {
    const parsed = signUpSchema.parse({
      ...valid,
      fullName: "  Ada Lovelace ",
      email: "  Ada@Example.COM ",
    });
    expect(parsed.email).toBe("ada@example.com");
    expect(parsed.fullName).toBe("Ada Lovelace");
  });

  it("requires at least 10 password characters", () => {
    const result = signUpSchema.safeParse({ ...valid, password: "123456789" });
    expect(result.success).toBe(false);
    expect(signUpSchema.safeParse({ ...valid, password: "1234567890" }).success).toBe(true);
  });

  it("does not trim the password", () => {
    expect(signUpSchema.parse({ ...valid, password: "  spaces  ok  " }).password).toBe(
      "  spaces  ok  ",
    );
  });

  it.each([
    ["missing name", { ...valid, fullName: "   " }],
    ["name too long", { ...valid, fullName: "x".repeat(121) }],
    ["bad email", { ...valid, email: "not-an-email" }],
    ["missing email", { ...valid, email: undefined }],
    ["missing password", { ...valid, password: undefined }],
  ])("rejects %s", (_label, input) => {
    expect(signUpSchema.safeParse(input).success).toBe(false);
  });
});

describe("signInSchema", () => {
  it("accepts any non-empty password, so the length rule is not revealed at sign-in", () => {
    const parsed = signInSchema.parse({ email: "A@Example.com", password: "x" });
    expect(parsed).toMatchObject({ email: "a@example.com", password: "x" });
  });

  it("rejects an empty password and a bad email", () => {
    expect(signInSchema.safeParse({ email: "a@example.com", password: "" }).success).toBe(false);
    expect(signInSchema.safeParse({ email: "a@", password: "x" }).success).toBe(false);
  });

  it("keeps `next` as an unvalidated string for the action to sanitise", () => {
    const parsed = signInSchema.parse({
      email: "a@example.com",
      password: "x",
      next: "//evil.example",
    });
    expect(parsed.next).toBe("//evil.example");
  });
});

describe("requestPasswordResetSchema and updatePasswordSchema", () => {
  it("validates the email", () => {
    expect(requestPasswordResetSchema.safeParse({ email: "a@example.com" }).success).toBe(true);
    expect(requestPasswordResetSchema.safeParse({ email: "" }).success).toBe(false);
  });

  it("applies the password policy to a new password", () => {
    expect(updatePasswordSchema.safeParse({ password: "short" }).success).toBe(false);
    expect(updatePasswordSchema.safeParse({ password: "x".repeat(73) }).success).toBe(false);
    expect(updatePasswordSchema.safeParse({ password: "correct horse battery" }).success).toBe(
      true,
    );
  });
});

describe("oauthSignInSchema", () => {
  it("accepts only providers the product has a button for", () => {
    expect(oauthSignInSchema.safeParse({ provider: "google" }).success).toBe(true);
    expect(oauthSignInSchema.safeParse({ provider: "myspace" }).success).toBe(false);
    expect(oauthSignInSchema.safeParse({}).success).toBe(false);
  });
});

describe("confirmQuerySchema", () => {
  it.each(["email", "signup", "recovery", "invite", "magiclink", "email_change"])(
    "accepts type %s",
    (type) => {
      expect(confirmQuerySchema.safeParse({ token_hash: "pkce_abc-123_DEF", type }).success).toBe(
        true,
      );
    },
  );

  it.each([
    ["unknown type", { token_hash: "abc", type: "sms" }],
    ["missing type", { token_hash: "abc" }],
    ["missing token", { type: "email" }],
    ["empty token", { token_hash: "", type: "email" }],
    ["token with other characters", { token_hash: "abc def/../x", type: "email" }],
    ["very long token", { token_hash: "a".repeat(513), type: "email" }],
  ])("rejects %s", (_label, input) => {
    expect(confirmQuerySchema.safeParse(input).success).toBe(false);
  });
});

describe("callbackQuerySchema", () => {
  it("requires a non-empty code", () => {
    expect(callbackQuerySchema.safeParse({ code: "abc" }).success).toBe(true);
    expect(callbackQuerySchema.safeParse({ code: "" }).success).toBe(false);
    expect(callbackQuerySchema.safeParse({}).success).toBe(false);
  });
});

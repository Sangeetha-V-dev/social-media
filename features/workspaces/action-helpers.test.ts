import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

const mocks = vi.hoisted(() => ({ error: vi.fn() }));
vi.mock("@/lib/logger", () => ({
  logger: { error: mocks.error, warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

import { internalFailure, rpcErrorToResult, validationFailure } from "./action-helpers";

beforeEach(() => {
  vi.clearAllMocks();
});

describe("rpcErrorToResult", () => {
  it.each([
    "UNAUTHENTICATED",
    "FORBIDDEN",
    "NOT_FOUND",
    "VALIDATION",
    "CONFLICT",
    "LIMIT_REACHED",
  ] as const)("keeps the stable code %s", (code) => {
    const result = rpcErrorToResult({ message: code, details: "anything" });
    expect(result.ok).toBe(false);
    expect(result.error.code).toBe(code);
    expect(result.error.message.length).toBeGreaterThan(0);
    expect(mocks.error).not.toHaveBeenCalled();
  });

  it("uses the message for the reason in `details`", () => {
    const result = rpcErrorToResult(
      { message: "CONFLICT", details: "invitation_expired", code: "SF409" },
      { invitation_expired: "This invitation has expired.", invitation_revoked: "Revoked." },
    );
    expect(result.error).toEqual({ code: "CONFLICT", message: "This invitation has expired." });
  });

  it("adds a field error when the reason names a field", () => {
    const result = rpcErrorToResult(
      { message: "CONFLICT", details: "slug_taken" },
      { slug_taken: { message: "That address is taken.", field: "slug" } },
    );
    expect(result.error).toEqual({
      code: "CONFLICT",
      message: "That address is taken.",
      fieldErrors: { slug: ["That address is taken."] },
    });
  });

  it("falls back to the default message for an unlisted reason", () => {
    const result = rpcErrorToResult({ message: "FORBIDDEN", details: "something_new" }, { other: "x" });
    expect(result.error.code).toBe("FORBIDDEN");
    expect(result.error.message).toBe("Your role does not allow this action.");
  });

  it("hides and logs anything that is not a stable code", () => {
    const result = rpcErrorToResult({
      message: 'duplicate key value violates unique constraint "workspaces_slug_key"',
      details: "Key (slug)=(acme) already exists.",
      code: "23505",
    });
    expect(result.error.code).toBe("INTERNAL");
    expect(result.error.message).not.toMatch(/duplicate|constraint|acme/);
    expect(mocks.error).toHaveBeenCalledTimes(1);
  });

  it("does not treat a look-alike message as a code", () => {
    expect(rpcErrorToResult({ message: "FORBIDDEN: nope" }).error.code).toBe("INTERNAL");
    expect(rpcErrorToResult({ message: "RATE_LIMITED" }).error.code).toBe("INTERNAL");
    expect(rpcErrorToResult({ message: "" }).error.code).toBe("INTERNAL");
  });
});

describe("validationFailure", () => {
  it("returns per-field messages", () => {
    const schema = z.object({ name: z.string().min(2, "Too short"), age: z.number("Not a number") });
    const parsed = schema.safeParse({ name: "a", age: "x" });
    if (parsed.success) throw new Error("expected a validation error");

    const result = validationFailure(parsed.error);
    expect(result.error.code).toBe("VALIDATION");
    expect(result.error.fieldErrors).toEqual({ name: ["Too short"], age: ["Not a number"] });
  });
});

describe("internalFailure", () => {
  it("logs the database text and shows a generic message", () => {
    const result = internalFailure("Update failed", {
      code: "42501",
      message: "permission denied for table x",
    });
    expect(result.error.code).toBe("INTERNAL");
    expect(result.error.message).not.toContain("permission denied");
    expect(mocks.error).toHaveBeenCalledWith("Update failed", {
      code: "42501",
      reason: "permission denied for table x",
    });
  });
});

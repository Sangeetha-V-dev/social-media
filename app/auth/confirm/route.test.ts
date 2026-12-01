// @vitest-environment node
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  verifyOtp: vi.fn(),
  createClient: vi.fn(),
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

vi.mock("@/lib/supabase/server", () => ({ createClient: mocks.createClient }));
vi.mock("@/lib/logger", () => ({ logger: mocks.logger }));

import { GET } from "./route";

const ORIGIN = "http://localhost:3000";
const TOKEN = "pkce_0123456789abcdef";
const FAILURE = `${ORIGIN}/login?error=link_invalid`;

function call(query: Record<string, string>) {
  const url = new URL("/auth/confirm", ORIGIN);
  for (const [name, value] of Object.entries(query)) url.searchParams.set(name, value);
  return GET(new NextRequest(url));
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.createClient.mockResolvedValue({ auth: { verifyOtp: mocks.verifyOtp } });
  mocks.verifyOtp.mockResolvedValue({ data: { user: {}, session: {} }, error: null });
});

describe("GET /auth/confirm", () => {
  it("verifies the token hash and redirects to `next`", async () => {
    const response = await call({ token_hash: TOKEN, type: "email", next: "/workspaces" });

    expect(mocks.verifyOtp).toHaveBeenCalledWith({ type: "email", token_hash: TOKEN });
    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe(`${ORIGIN}/workspaces`);
  });

  it("keeps the query string of a safe `next`", async () => {
    const response = await call({ token_hash: TOKEN, type: "invite", next: "/invite/abc?x=1" });

    expect(response.headers.get("location")).toBe(`${ORIGIN}/invite/abc?x=1`);
  });

  it("falls back to /workspaces when `next` is missing", async () => {
    const response = await call({ token_hash: TOKEN, type: "email" });

    expect(response.headers.get("location")).toBe(`${ORIGIN}/workspaces`);
  });

  it.each([
    "https://evil.example/",
    "//evil.example",
    "/\\evil.example",
    "javascript:alert(1)",
    "evil.example",
  ])("ignores the unsafe `next` value %j", async (next) => {
    const response = await call({ token_hash: TOKEN, type: "email", next });

    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe(`${ORIGIN}/workspaces`);
  });

  it("always sends a recovery link to /reset-password", async () => {
    const response = await call({ token_hash: TOKEN, type: "recovery", next: "/w/acme/team" });

    expect(mocks.verifyOtp).toHaveBeenCalledWith({ type: "recovery", token_hash: TOKEN });
    expect(response.headers.get("location")).toBe(`${ORIGIN}/reset-password`);
  });

  it.each([
    ["no parameters", {}],
    ["a missing token", { type: "email" }],
    ["a missing type", { token_hash: TOKEN }],
    ["an unknown type", { token_hash: TOKEN, type: "sms" }],
    ["a malformed token", { token_hash: "../../etc/passwd", type: "email" }],
  ])("redirects to /login without calling Supabase for %s", async (_label, query) => {
    const response = await call(query);

    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe(FAILURE);
    expect(mocks.createClient).not.toHaveBeenCalled();
  });

  it("redirects to /login with a generic error when verifyOtp fails", async () => {
    mocks.verifyOtp.mockResolvedValue({
      data: { user: null, session: null },
      error: { name: "AuthApiError", code: "otp_expired", status: 403, message: "Token expired" },
    });

    const response = await call({ token_hash: TOKEN, type: "email", next: "/workspaces" });

    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe(FAILURE);
  });

  it("does not log the token", async () => {
    mocks.verifyOtp.mockResolvedValue({
      data: { user: null, session: null },
      error: { name: "AuthApiError", code: "otp_expired", status: 403, message: "Token expired" },
    });

    await call({ token_hash: TOKEN, type: "email" });

    expect(mocks.logger.warn).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(mocks.logger.warn.mock.calls)).not.toContain(TOKEN);
  });
});

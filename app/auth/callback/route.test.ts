// @vitest-environment node
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  exchangeCodeForSession: vi.fn(),
  createClient: vi.fn(),
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

vi.mock("@/lib/supabase/server", () => ({ createClient: mocks.createClient }));
vi.mock("@/lib/logger", () => ({ logger: mocks.logger }));

import { GET } from "./route";

const ORIGIN = "http://localhost:3000";
const CODE = "4f6c2d1e-pkce-code";
const FAILURE = `${ORIGIN}/login?error=oauth_failed`;

function call(query: Record<string, string>) {
  const url = new URL("/auth/callback", ORIGIN);
  for (const [name, value] of Object.entries(query)) url.searchParams.set(name, value);
  return GET(new NextRequest(url));
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.createClient.mockResolvedValue({
    auth: { exchangeCodeForSession: mocks.exchangeCodeForSession },
  });
  mocks.exchangeCodeForSession.mockResolvedValue({ data: { user: {}, session: {} }, error: null });
});

describe("GET /auth/callback", () => {
  it("exchanges the code and redirects to /workspaces by default", async () => {
    const response = await call({ code: CODE });

    expect(mocks.exchangeCodeForSession).toHaveBeenCalledWith(CODE);
    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe(`${ORIGIN}/workspaces`);
  });

  it("returns to a safe relative `next` path", async () => {
    const response = await call({ code: CODE, next: "/w/acme/dashboard" });

    expect(response.headers.get("location")).toBe(`${ORIGIN}/w/acme/dashboard`);
  });

  it.each(["https://evil.example/", "//evil.example", "/\\evil.example", "evil.example"])(
    "ignores the unsafe `next` value %j",
    async (next) => {
      const response = await call({ code: CODE, next });

      expect(response.headers.get("location")).toBe(`${ORIGIN}/workspaces`);
    },
  );

  it.each([
    ["a missing code", {}],
    ["an empty code", { code: "" }],
    ["a provider error", { error: "access_denied", error_description: "User cancelled" }],
  ])("redirects to /login without calling Supabase for %s", async (_label, query) => {
    const response = await call(query);

    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe(FAILURE);
    expect(mocks.createClient).not.toHaveBeenCalled();
  });

  it("redirects to /login with a generic error when the exchange fails", async () => {
    mocks.exchangeCodeForSession.mockResolvedValue({
      data: { user: null, session: null },
      error: { name: "AuthApiError", code: "flow_state_not_found", status: 404, message: "x" },
    });

    const response = await call({ code: CODE, next: "/w/acme/dashboard" });

    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe(FAILURE);
    expect(JSON.stringify(mocks.logger.warn.mock.calls)).not.toContain(CODE);
  });
});

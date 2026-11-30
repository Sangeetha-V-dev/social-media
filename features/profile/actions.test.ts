// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getSession: vi.fn(),
  createClient: vi.fn(),
  cookieSet: vi.fn(),
  revalidatePath: vi.fn(),
  env: { NODE_ENV: "production" as "production" | "development" },
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

vi.mock("next/cache", () => ({ revalidatePath: mocks.revalidatePath }));
vi.mock("next/headers", () => ({ cookies: async () => ({ set: mocks.cookieSet }) }));
vi.mock("@/config/env", () => ({ env: mocks.env }));
vi.mock("@/lib/dal/session", () => ({
  getSession: mocks.getSession,
  requireSession: vi.fn(),
}));
vi.mock("@/lib/supabase/server", () => ({ createClient: mocks.createClient }));
vi.mock("@/lib/logger", () => ({ logger: mocks.logger }));

import { fakeSupabase, TEST_IDS } from "@/features/workspaces/test-support";

import { updateProfileAction, updateThemeAction } from "./actions";
import { themeSchema, updateProfileSchema, type UpdateProfileInput } from "./schemas";

const USER = { id: TEST_IDS.user, email: "owner@acme.test", aal: "aal1" };

const profileRow = {
  id: TEST_IDS.user,
  full_name: "Olivia Owner",
  avatar_url: null,
  timezone: "Europe/London",
  theme: "dark",
  onboarding_completed_at: null,
};

const input: UpdateProfileInput = {
  fullName: "  Olivia Owner ",
  timezone: "Europe/London",
  theme: "dark",
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.env.NODE_ENV = "production";
  mocks.getSession.mockResolvedValue(USER);
});

describe("profile schemas", () => {
  it("trims the name and accepts the three themes", () => {
    expect(updateProfileSchema.parse(input).fullName).toBe("Olivia Owner");
    for (const theme of ["light", "dark", "system"]) {
      expect(themeSchema.safeParse(theme).success).toBe(true);
    }
  });

  it.each([
    ["an empty name", { ...input, fullName: "   " }],
    ["a name that is too long", { ...input, fullName: "x".repeat(121) }],
    ["an unknown time zone", { ...input, timezone: "Moon/Base" }],
    ["an unknown theme", { ...input, theme: "sepia" }],
    ["a missing theme", { fullName: "Olivia", timezone: "UTC" }],
  ])("refuses %s", (_label, bad) => {
    expect(updateProfileSchema.safeParse(bad).success).toBe(false);
  });
});

describe("updateProfileAction", () => {
  it("refuses a signed-out caller before touching the database", async () => {
    mocks.getSession.mockResolvedValue(null);

    expect(await updateProfileAction(input)).toMatchObject({
      ok: false,
      error: { code: "UNAUTHENTICATED" },
    });
    expect(mocks.createClient).not.toHaveBeenCalled();
    expect(mocks.cookieSet).not.toHaveBeenCalled();
  });

  it.each([
    ["an empty name", { ...input, fullName: "" }, "fullName"],
    ["an unknown time zone", { ...input, timezone: "+02:00" }, "timezone"],
    ["an unknown theme", { ...input, theme: "neon" as never }, "theme"],
  ])("refuses %s with a field error", async (_label, bad, field) => {
    const result = await updateProfileAction(bad);

    expect(result).toMatchObject({ ok: false, error: { code: "VALIDATION" } });
    if (!result.ok) expect(result.error.fieldErrors?.[field]).toBeDefined();
    expect(mocks.createClient).not.toHaveBeenCalled();
  });

  it("updates only the row of the session user, whatever the input says", async () => {
    const supabase = fakeSupabase({ profiles: { data: profileRow } });
    mocks.createClient.mockResolvedValue(supabase.client);

    const result = await updateProfileAction({
      ...input,
      // Extra keys are dropped by the schema: the id always comes from the session.
      id: TEST_IDS.otherUser,
    } as UpdateProfileInput);

    expect(result).toEqual({
      ok: true,
      data: {
        id: TEST_IDS.user,
        email: "owner@acme.test",
        fullName: "Olivia Owner",
        avatarUrl: null,
        timezone: "Europe/London",
        theme: "dark",
        onboardingCompletedAt: null,
      },
    });
    const [query] = supabase.queriesFor("profiles");
    expect(query?.argsOf("update")).toEqual([
      { full_name: "Olivia Owner", timezone: "Europe/London", theme: "dark" },
    ]);
    expect(query?.has("eq", "id", TEST_IDS.user)).toBe(true);
  });

  it("mirrors the theme to a readable cookie for one year", async () => {
    const supabase = fakeSupabase({ profiles: { data: profileRow } });
    mocks.createClient.mockResolvedValue(supabase.client);

    await updateProfileAction(input);

    expect(mocks.cookieSet).toHaveBeenCalledWith("theme", "dark", {
      path: "/",
      maxAge: 31_536_000,
      sameSite: "lax",
      secure: true,
    });
  });

  it("does not set the cookie when the update fails", async () => {
    const supabase = fakeSupabase({ profiles: { error: { message: "permission denied", code: "42501" } } });
    mocks.createClient.mockResolvedValue(supabase.client);

    const result = await updateProfileAction(input);

    expect(result).toMatchObject({ ok: false, error: { code: "INTERNAL" } });
    if (!result.ok) expect(result.error.message).not.toContain("permission denied");
    expect(mocks.cookieSet).not.toHaveBeenCalled();
  });

  it("answers NOT_FOUND when the profile row is missing", async () => {
    const supabase = fakeSupabase({ profiles: { data: null } });
    mocks.createClient.mockResolvedValue(supabase.client);
    expect(await updateProfileAction(input)).toMatchObject({ error: { code: "NOT_FOUND" } });
  });
});

describe("updateThemeAction", () => {
  it("refuses a signed-out caller and an unknown theme", async () => {
    mocks.getSession.mockResolvedValue(null);
    expect(await updateThemeAction({ theme: "dark" })).toMatchObject({
      error: { code: "UNAUTHENTICATED" },
    });

    mocks.getSession.mockResolvedValue(USER);
    expect(await updateThemeAction({ theme: "blue" as never })).toMatchObject({
      error: { code: "VALIDATION" },
    });
    expect(mocks.createClient).not.toHaveBeenCalled();
    expect(mocks.cookieSet).not.toHaveBeenCalled();
  });

  it("saves the theme on the own row and sets the cookie", async () => {
    mocks.env.NODE_ENV = "development";
    const supabase = fakeSupabase({ profiles: {} });
    mocks.createClient.mockResolvedValue(supabase.client);

    expect(await updateThemeAction({ theme: "light" })).toEqual({ ok: true, data: undefined });

    const [query] = supabase.queriesFor("profiles");
    expect(query?.argsOf("update")).toEqual([{ theme: "light" }]);
    expect(query?.has("eq", "id", TEST_IDS.user)).toBe(true);
    expect(mocks.cookieSet).toHaveBeenCalledWith(
      "theme",
      "light",
      expect.objectContaining({ secure: false, path: "/" }),
    );
  });
});

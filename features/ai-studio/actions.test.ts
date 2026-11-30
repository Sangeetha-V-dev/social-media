import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  fakeContext,
  fakeSupabase,
  TEST_IDS,
  type AuthState,
  type FakeResult,
  type FakeSupabase,
} from "@/features/workspaces/test-support";
import { FAKE_OUTPUT_MARKER, FAKE_TOKEN_PREFIX, createFakeProvider } from "@/lib/ai/providers/fake";
import type { Role } from "@/lib/dal/permissions";

import {
  createCampaignDraftsAction,
  createDraftFromAiAction,
  generateCampaignAction,
  generateCaptionsAction,
  generateIdeasAction,
  repurposeContentAction,
  rewriteContentAction,
  suggestHashtagsAction,
} from "./actions";

const mocks = vi.hoisted(() => ({
  auth: { signedIn: true, ctx: null } as { signedIn: boolean; ctx: unknown },
  revalidatePath: vi.fn(),
  rateLimit: vi.fn(),
  availability: vi.fn(),
  provider: vi.fn(),
  tryConsumeCredits: vi.fn(),
  refundCredits: vi.fn(),
  recordGeneration: vi.fn(),
  logActivity: vi.fn(),
  fetchPublishTargets: vi.fn(),
}));

vi.mock("next/cache", () => ({ revalidatePath: mocks.revalidatePath }));
vi.mock("@/lib/dal/workspace", async () => {
  const support = await import("@/features/workspaces/test-support");
  return {
    authorizeAction: (slug: string, permission: Parameters<ReturnType<typeof support.authorizeWith>>[1]) =>
      support.authorizeWith(mocks.auth as AuthState)(slug, permission),
  };
});
vi.mock("@/lib/security/rate-limit", () => ({ rateLimit: mocks.rateLimit }));
vi.mock("@/lib/ai/registry", () => ({ getAIAvailability: mocks.availability, getAIProvider: mocks.provider }));
vi.mock("@/lib/ai/usage", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/ai/usage")>()),
  tryConsumeCredits: mocks.tryConsumeCredits,
  refundCredits: mocks.refundCredits,
  recordGeneration: mocks.recordGeneration,
}));
vi.mock("@/lib/audit/log", () => ({ logActivity: mocks.logActivity }));
vi.mock("@/features/posts/queries", () => ({ fetchPublishTargets: mocks.fetchPublishTargets }));
vi.mock("@/lib/logger", () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

const GENERATION_ID = "90000000-0000-4000-8000-000000000001";
const POST_ID = "70000000-0000-4000-8000-000000000001";
const ACCOUNT_A = "aaaaaaaa-0000-4000-8000-0000000000a1";
const ACCOUNT_B = "aaaaaaaa-0000-4000-8000-0000000000a2";

const slug = { workspaceSlug: "acme" };
const captions = { ...slug, topic: "Our spring sale", tone: "friendly", platform: "instagram", count: 2 };
const hashtags = { ...slug, text: "Fresh bread every morning", platform: "instagram", count: 5 };
const rewrite = { ...slug, text: "we r open today come by", mode: "fix_grammar" };
const repurpose = { ...slug, text: "A long announcement about the new shop", targetPlatforms: ["instagram", "facebook"] };
const ideas = { ...slug, topic: "Sourdough baking", count: 3, useTopPosts: false };
const campaign = {
  ...slug,
  goal: "Announce the autumn menu",
  startDate: "2027-01-04",
  endDate: "2027-01-17",
  postsPerWeek: 2,
  accountIds: [ACCOUNT_A, ACCOUNT_B],
};

const GENERATING = [
  ["generateCaptionsAction", generateCaptionsAction, captions, "caption"],
  ["suggestHashtagsAction", suggestHashtagsAction, hashtags, "hashtags"],
  ["rewriteContentAction", rewriteContentAction, rewrite, "rewrite"],
  ["repurposeContentAction", repurposeContentAction, repurpose, "repurpose"],
  ["generateIdeasAction", generateIdeasAction, ideas, "ideas"],
  ["generateCampaignAction", generateCampaignAction, campaign, "campaign"],
] as const;

function signIn(
  role: Role,
  tables: Record<string, FakeResult | FakeResult[]> = {},
  rpcs: Record<string, FakeResult | FakeResult[]> = {},
): FakeSupabase {
  const supabase = fakeSupabase(
    {
      subscription_plans: { data: { limits: { ai_credits_per_month: 50 } } },
      ai_generations: { data: { id: GENERATION_ID } },
      ...tables,
    },
    { create_post_with_variants: { data: POST_ID }, analytics_top_posts: { data: { posts: [] } }, ...rpcs },
  );
  mocks.auth.signedIn = true;
  mocks.auth.ctx = fakeContext(role, supabase.client);
  return supabase;
}

function expectNoAiCall() {
  expect(mocks.provider).not.toHaveBeenCalled();
  expect(mocks.tryConsumeCredits).not.toHaveBeenCalled();
  expect(mocks.recordGeneration).not.toHaveBeenCalled();
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.rateLimit.mockResolvedValue({ allowed: true, retryAfterSeconds: 0 });
  mocks.availability.mockReturnValue({ available: true, provider: "fake", synthetic: true });
  mocks.provider.mockImplementation(() => createFakeProvider());
  mocks.tryConsumeCredits.mockResolvedValue({ allowed: true, used: 3, limit: 50, remaining: 47, periodStart: "2026-11-01" });
  mocks.refundCredits.mockResolvedValue(2);
  mocks.recordGeneration.mockResolvedValue({ id: GENERATION_ID });
  mocks.logActivity.mockResolvedValue(true);
  mocks.fetchPublishTargets.mockResolvedValue([
    { accountId: ACCOUNT_A, platform: "instagram" },
    { accountId: ACCOUNT_B, platform: "facebook" },
  ]);
});

describe.each(GENERATING)("%s", (_name, action, validInput, kind) => {
  it("refuses a signed-out caller", async () => {
    mocks.auth.signedIn = false;
    mocks.auth.ctx = null;

    expect(await action(validInput)).toMatchObject({ ok: false, error: { code: "UNAUTHENTICATED" } });
    expectNoAiCall();
  });

  it("refuses a viewer", async () => {
    signIn("viewer");

    expect(await action(validInput)).toMatchObject({ ok: false, error: { code: "FORBIDDEN" } });
    expectNoAiCall();
  });

  it("refuses invalid input", async () => {
    signIn("editor");

    expect(await action({ ...slug })).toMatchObject({ ok: false, error: { code: "VALIDATION" } });
    expect(await action(null)).toMatchObject({ ok: false, error: { code: "NOT_FOUND" } });
    expectNoAiCall();
  });

  it("refuses when the credits are used up", async () => {
    signIn("editor");
    mocks.tryConsumeCredits.mockResolvedValue({ allowed: false, used: 50, limit: 50, remaining: 0, periodStart: "2026-11-01" });

    expect(await action(validInput)).toMatchObject({ ok: false, error: { code: "LIMIT_REACHED" } });
    expect(mocks.provider).not.toHaveBeenCalled();
  });

  it("returns synthetic output with the log reference and the new credit usage, and creates no post", async () => {
    const supabase = signIn("contributor");

    const result = await action(validInput);

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data).toMatchObject({
      generationId: GENERATION_ID,
      synthetic: true,
      usage: { used: 3, limit: 50, remaining: 47 },
    });
    expect(mocks.recordGeneration.mock.calls[0]?.[1]).toMatchObject({ kind, status: "succeeded" });
    // A generation only returns text: nothing is written to posts, nothing is scheduled.
    expect(supabase.rpc.mock.calls.map(([name]) => name)).not.toContain("create_post_with_variants");
    expect(mocks.logActivity).not.toHaveBeenCalled();
  });
});

describe("generated content", () => {
  it("captions: at most the requested number, as plain strings", async () => {
    signIn("editor");
    const result = await generateCaptionsAction(captions);
    expect(result.ok && result.data.captions.length).toBe(2);
    expect(result.ok && result.data.captions.every((caption) => caption.includes(FAKE_OUTPUT_MARKER))).toBe(true);
  });

  it("hashtags: normalised tags with a reason each", async () => {
    signIn("editor");
    const result = await suggestHashtagsAction(hashtags);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.hashtags.length).toBeGreaterThan(0);
    expect(result.data.hashtags.length).toBeLessThanOrEqual(5);
    for (const item of result.data.hashtags) expect(item.tag.startsWith(`#${FAKE_TOKEN_PREFIX}`)).toBe(true);
  });

  it("repurpose: one variant per requested platform", async () => {
    signIn("editor");
    const result = await repurposeContentAction(repurpose);
    expect(result.ok && result.data.variants.map((variant) => variant.platform)).toEqual(["instagram", "facebook"]);
  });

  it("rewrite: refuses a text over the length cap before any credit is taken", async () => {
    signIn("editor");
    const result = await rewriteContentAction({ ...rewrite, text: "x".repeat(5001) });
    expect(result).toMatchObject({ ok: false, error: { code: "VALIDATION" } });
    expectNoAiCall();
  });

  it("ideas: reads the workspace's own top posts on the server when asked to", async () => {
    const supabase = signIn("editor", {}, { analytics_top_posts: { data: { posts: [{ text: "Our best post" }, { text: null }] } } });

    const result = await generateIdeasAction({ ...ideas, useTopPosts: true });

    expect(result.ok).toBe(true);
    const call = supabase.rpc.mock.calls.find(([name]) => name === "analytics_top_posts");
    expect(call?.[1]).toMatchObject({ p_workspace_id: TEST_IDS.workspace, p_limit: 5 });
    // The stored request shows that only the text was passed on.
    expect(mocks.recordGeneration.mock.calls[0]?.[1]).toMatchObject({ input: { topPosts: [{ text: "Our best post" }] } });
  });

  it("ideas: does not read posts unless asked", async () => {
    const supabase = signIn("editor");
    await generateIdeasAction(ideas);
    expect(supabase.rpc.mock.calls.map(([name]) => name)).not.toContain("analytics_top_posts");
  });
});

describe("generateCampaignAction", () => {
  it("returns a dated plan of drafts for the platforms of the selected accounts", async () => {
    signIn("editor");

    const result = await generateCampaignAction(campaign);

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.accountIds).toEqual([ACCOUNT_A, ACCOUNT_B]);
    expect(result.data.drafts.map((draft) => draft.date)).toEqual(["2027-01-04", "2027-01-07", "2027-01-11", "2027-01-14"]);
    expect(mocks.fetchPublishTargets.mock.calls[0]?.[1]).toEqual({ accountIds: [ACCOUNT_A, ACCOUNT_B] });
    expect(mocks.recordGeneration.mock.calls[0]?.[1]).toMatchObject({ input: { platforms: ["instagram", "facebook"] } });
  });

  it("refuses an account of another workspace before any credit is taken", async () => {
    signIn("editor");
    mocks.fetchPublishTargets.mockResolvedValue([{ accountId: ACCOUNT_A, platform: "instagram" }]);

    const result = await generateCampaignAction(campaign);

    expect(result).toMatchObject({ ok: false, error: { code: "VALIDATION" } });
    expectNoAiCall();
  });

  it("refuses an end date before the start date", async () => {
    signIn("editor");
    const result = await generateCampaignAction({ ...campaign, endDate: "2027-01-01" });
    expect(result).toMatchObject({ ok: false, error: { code: "VALIDATION" } });
    expectNoAiCall();
  });
});

describe("createDraftFromAiAction (Use in composer)", () => {
  const input = { ...slug, text: "A caption to edit", generationId: GENERATION_ID };

  it("refuses a signed-out caller, a viewer and empty text", async () => {
    mocks.auth.signedIn = false;
    mocks.auth.ctx = null;
    expect(await createDraftFromAiAction(input)).toMatchObject({ ok: false, error: { code: "UNAUTHENTICATED" } });

    const supabase = signIn("viewer");
    expect(await createDraftFromAiAction(input)).toMatchObject({ ok: false, error: { code: "FORBIDDEN" } });

    signIn("editor");
    expect(await createDraftFromAiAction({ ...input, text: "  " })).toMatchObject({ ok: false, error: { code: "VALIDATION" } });
    expect(supabase.rpc).not.toHaveBeenCalled();
  });

  it("is rate limited as a post write", async () => {
    const supabase = signIn("editor");
    mocks.rateLimit.mockResolvedValue({ allowed: false, retryAfterSeconds: 4 });

    expect(await createDraftFromAiAction(input)).toMatchObject({ ok: false, error: { code: "RATE_LIMITED" } });
    expect(mocks.rateLimit).toHaveBeenCalledWith("postWrite", TEST_IDS.user);
    expect(supabase.rpc).not.toHaveBeenCalled();
  });

  it("creates one draft with the text, marked as AI, in the verified workspace", async () => {
    const supabase = signIn("contributor");

    const result = await createDraftFromAiAction(input);

    expect(result).toEqual({ ok: true, data: { postId: POST_ID } });
    expect(supabase.rpc).toHaveBeenCalledTimes(1);
    expect(supabase.rpc.mock.calls[0]).toEqual([
      "create_post_with_variants",
      {
        p_workspace_id: TEST_IDS.workspace,
        p_payload: { content: "A caption to edit", source: "ai", ai_generation_id: GENERATION_ID, variants: [], media: [] },
      },
    ]);
    expect(supabase.queriesFor("ai_generations")[0]?.has("eq", "workspace_id", TEST_IDS.workspace)).toBe(true);
    expect(mocks.logActivity).toHaveBeenCalledWith(expect.anything(), "post.created", { type: "post", id: POST_ID }, expect.objectContaining({ source: "ai" }));
  });

  it("does not link a generation that is not visible in this workspace", async () => {
    const supabase = signIn("editor", { ai_generations: { data: null } });

    await createDraftFromAiAction(input);

    expect(supabase.rpc.mock.calls[0]?.[1]).toMatchObject({ p_payload: { ai_generation_id: null } });
  });
});

describe("createCampaignDraftsAction (the confirmation step)", () => {
  const input = {
    ...slug,
    generationId: GENERATION_ID,
    accountIds: [ACCOUNT_A, ACCOUNT_B],
    drafts: [
      { date: "2027-01-04", theme: "Opening", text: "First post" },
      { date: "2027-01-07", theme: "Menu", text: "Second post" },
    ],
  };

  it("refuses a signed-out caller, a viewer and an empty selection", async () => {
    mocks.auth.signedIn = false;
    mocks.auth.ctx = null;
    expect(await createCampaignDraftsAction(input)).toMatchObject({ ok: false, error: { code: "UNAUTHENTICATED" } });

    signIn("viewer");
    expect(await createCampaignDraftsAction(input)).toMatchObject({ ok: false, error: { code: "FORBIDDEN" } });

    const supabase = signIn("editor");
    expect(await createCampaignDraftsAction({ ...input, drafts: [] })).toMatchObject({ ok: false, error: { code: "VALIDATION" } });
    expect(supabase.rpc).not.toHaveBeenCalled();
  });

  it("refuses a plan that is not a campaign generation of this workspace", async () => {
    const supabase = signIn("editor", { ai_generations: { data: null } });

    expect(await createCampaignDraftsAction(input)).toMatchObject({ ok: false, error: { code: "NOT_FOUND" } });
    expect(supabase.queriesFor("ai_generations")[0]?.has("eq", "kind", "campaign")).toBe(true);
    expect(supabase.rpc).not.toHaveBeenCalled();
  });

  it("creates one DRAFT per confirmed text, for the selected accounts, and schedules nothing", async () => {
    const supabase = signIn("contributor");

    const result = await createCampaignDraftsAction(input);

    expect(result).toEqual({ ok: true, data: { generationId: GENERATION_ID, drafts: [{ postId: POST_ID }, { postId: POST_ID }] } });
    expect(supabase.rpc.mock.calls.map(([name]) => name)).toEqual(["create_post_with_variants", "create_post_with_variants"]);
    const payload = (supabase.rpc.mock.calls[0]?.[1] as { p_payload: Record<string, unknown> }).p_payload;
    expect(payload).toMatchObject({
      title: "2027-01-04 · Opening",
      content: "First post",
      source: "ai",
      ai_generation_id: GENERATION_ID,
      variants: [
        { social_account_id: ACCOUNT_A, content: null, platform_options: {} },
        { social_account_id: ACCOUNT_B, content: null, platform_options: {} },
      ],
    });
    expect(payload).not.toHaveProperty("scheduled_at");
    expect(mocks.logActivity).toHaveBeenCalledWith(
      expect.anything(),
      "ai.campaign_drafts_created",
      { type: "ai_generation", id: GENERATION_ID },
      { drafts: 2, requested: 2, accounts: 2 },
    );
    // No AI call and no credit: the plan was paid for when it was generated.
    expectNoAiCall();
  });

  it("says how many drafts exist when a later one fails", async () => {
    signIn("editor", {}, { create_post_with_variants: [{ data: POST_ID }, { data: null, error: { message: "boom" } }] });

    const result = await createCampaignDraftsAction(input);

    expect(result).toMatchObject({ ok: false, error: { code: "INTERNAL" } });
    if (!result.ok) expect(result.error.message).toContain("1 of 2");
  });
});

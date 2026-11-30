// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  authorizeAction: vi.fn(),
  logActivity: vi.fn(),
  rateLimit: vi.fn(),
  revalidatePath: vi.fn(),
  assertWithinLimit: vi.fn(),
  loadPostRow: vi.fn(),
  validateStoredPost: vi.fn(),
  schedulePublishRun: vi.fn(),
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

vi.mock("next/cache", () => ({ revalidatePath: mocks.revalidatePath }));
vi.mock("@/lib/dal/workspace", () => ({ authorizeAction: mocks.authorizeAction }));
vi.mock("@/lib/audit/log", () => ({ logActivity: mocks.logActivity }));
vi.mock("@/lib/security/rate-limit", () => ({ rateLimit: mocks.rateLimit }));
vi.mock("@/lib/logger", () => ({ logger: mocks.logger }));
vi.mock("@/features/billing/limits", () => ({ assertWithinLimit: mocks.assertWithinLimit }));
vi.mock("@/features/posts/post-store", () => ({
  loadPostRow: mocks.loadPostRow,
  validateStoredPost: mocks.validateStoredPost,
}));
vi.mock("@/features/posts/validation", () => ({
  platformsWithErrors: (validation: { variants: Array<{ platform: string; issues: unknown[] }> }) =>
    validation.variants.filter((variant) => variant.issues.length > 0).map((variant) => variant.platform),
}));
vi.mock("./worker", () => ({ schedulePublishRun: mocks.schedulePublishRun }));

import {
  authorizeWith,
  fakeContext,
  fakeSupabase,
  TEST_IDS,
  type AuthState,
  type FakeResult,
  type FakeSupabase,
} from "@/features/workspaces/test-support";
import type { Role } from "@/lib/dal/permissions";

import {
  cancelScheduledPostAction,
  publishNowAction,
  reschedulePostAction,
  resolveVerificationAction,
  retryVariantAction,
  schedulePostAction,
} from "./actions";

const POST = "dddddddd-0000-4000-8000-000000000101";
const VARIANT = "eeeeeeee-0000-4000-8000-000000000201";
const JOB = "11111111-0000-4000-8000-000000000001";
const NOW = new Date("2026-11-30T10:00:00.000Z");
const NEW_YORK = "America/New_York";

const state: AuthState = { signedIn: true, ctx: null };

function actAs(role: Role, supabase: FakeSupabase, workspace: { approvalRequired?: boolean } = {}) {
  state.signedIn = true;
  state.ctx = fakeContext(role, supabase.client, workspace);
}

function post(status = "draft") {
  return { post: { id: POST, authorId: TEST_IDS.user, status, title: "Launch", updatedAt: NOW.toISOString() }, error: null };
}

const rpcs = (overrides: Record<string, FakeResult | FakeResult[]> = {}) => ({
  schedule_post: {},
  reschedule_post: {},
  cancel_scheduled_post: {},
  retry_post_variant: { data: JOB },
  resolve_variant_verification: {},
  ...overrides,
});

const input = (overrides: Record<string, unknown> = {}) => ({
  workspaceSlug: "acme",
  postId: POST,
  localDateTime: "2026-12-01T09:30",
  timezone: "Europe/London",
  ...overrides,
});

const VALID = { postIssues: [], variants: [], hasErrors: false };

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  state.signedIn = true;
  state.ctx = null;
  mocks.authorizeAction.mockImplementation(authorizeWith(state));
  mocks.logActivity.mockResolvedValue(true);
  mocks.rateLimit.mockResolvedValue({ allowed: true, retryAfterSeconds: 0 });
  mocks.assertWithinLimit.mockResolvedValue({ ok: true, metric: "scheduled_posts", limit: 100, used: 1, planName: "Pro" });
  mocks.loadPostRow.mockResolvedValue(post());
  mocks.validateStoredPost.mockResolvedValue(VALID);
});

afterEach(() => {
  vi.useRealTimers();
});

describe("schedulePostAction", () => {
  it("answers UNAUTHENTICATED when signed out and touches nothing", async () => {
    state.signedIn = false;
    const result = await schedulePostAction(input());
    expect(result).toMatchObject({ ok: false, error: { code: "UNAUTHENTICATED" } });
    expect(mocks.loadPostRow).not.toHaveBeenCalled();
  });

  it("answers NOT_FOUND for a workspace the caller is not a member of", async () => {
    const supabase = fakeSupabase({}, rpcs());
    actAs("owner", supabase);
    const result = await schedulePostAction(input({ workspaceSlug: "other" }));
    expect(result).toMatchObject({ ok: false, error: { code: "NOT_FOUND" } });
    expect(supabase.rpc).not.toHaveBeenCalled();
  });

  it.each(["contributor", "viewer"] as const)("answers FORBIDDEN to a %s", async (role) => {
    const supabase = fakeSupabase({}, rpcs());
    actAs(role, supabase);
    const result = await schedulePostAction(input());
    expect(result).toMatchObject({ ok: false, error: { code: "FORBIDDEN" } });
    expect(supabase.rpc).not.toHaveBeenCalled();
    expect(mocks.logActivity).not.toHaveBeenCalled();
  });

  it.each([
    ["a post id that is not a UUID", { postId: "42" }, "postId"],
    ["an instant instead of a wall-clock time", { localDateTime: "2026-12-01T09:30:00Z" }, "localDateTime"],
    ["a missing time", { localDateTime: "2026-12-01" }, "localDateTime"],
    ["an unknown time zone", { timezone: "Mars/Olympus" }, "timezone"],
    ["a fixed offset instead of a zone", { timezone: "+05:30" }, "timezone"],
  ])("answers VALIDATION for %s", async (_name, overrides, field) => {
    const supabase = fakeSupabase({}, rpcs());
    actAs("editor", supabase);
    const result = await schedulePostAction(input(overrides));
    expect(result).toMatchObject({ ok: false, error: { code: "VALIDATION" } });
    expect(result.ok ? null : result.error.fieldErrors?.[field]).toBeTruthy();
    expect(supabase.rpc).not.toHaveBeenCalled();
  });

  it("answers VALIDATION for a calendar date that does not exist", async () => {
    const supabase = fakeSupabase({}, rpcs());
    actAs("editor", supabase);
    const result = await schedulePostAction(input({ localDateTime: "2027-02-30T09:00" }));
    expect(result).toMatchObject({ ok: false, error: { code: "VALIDATION" } });
    expect(supabase.rpc).not.toHaveBeenCalled();
  });

  it("answers RATE_LIMITED when the caller writes too fast", async () => {
    mocks.rateLimit.mockResolvedValue({ allowed: false, retryAfterSeconds: 12 });
    actAs("editor", fakeSupabase({}, rpcs()));
    expect(await schedulePostAction(input())).toMatchObject({ ok: false, error: { code: "RATE_LIMITED", retryAfterSeconds: 12 } });
  });

  it("answers NOT_FOUND for a post of another workspace", async () => {
    mocks.loadPostRow.mockResolvedValue({ post: null, error: null });
    const supabase = fakeSupabase({}, rpcs());
    actAs("editor", supabase);
    expect(await schedulePostAction(input())).toMatchObject({ ok: false, error: { code: "NOT_FOUND" } });
    expect(supabase.rpc).not.toHaveBeenCalled();
  });

  it("refuses a time in the past", async () => {
    const supabase = fakeSupabase({}, rpcs());
    actAs("editor", supabase);
    const result = await schedulePostAction(input({ localDateTime: "2026-11-30T09:00" }));
    expect(result).toMatchObject({ ok: false, error: { code: "VALIDATION", message: expect.stringMatching(/already passed/) } });
    expect(supabase.rpc).not.toHaveBeenCalled();
  });

  it("refuses a time sooner than the 2-minute lead time and accepts one just after it", async () => {
    const supabase = fakeSupabase({}, rpcs());
    actAs("editor", supabase);
    // London is on UTC in November: 10:01 local is one minute from now.
    const tooSoon = await schedulePostAction(input({ localDateTime: "2026-11-30T10:01" }));
    expect(tooSoon).toMatchObject({ ok: false, error: { code: "VALIDATION", message: expect.stringMatching(/at least 2 minutes/) } });
    expect(tooSoon.ok ? null : tooSoon.error.fieldErrors?.localDateTime).toBeTruthy();
    expect(supabase.rpc).not.toHaveBeenCalled();

    const fine = await schedulePostAction(input({ localDateTime: "2026-11-30T10:02" }));
    expect(fine).toMatchObject({ ok: true, data: { scheduledAt: "2026-11-30T10:02:00.000Z" } });
  });

  it("rejects a local time that does not exist (clocks go forward) with a reason", async () => {
    const supabase = fakeSupabase({}, rpcs());
    actAs("editor", supabase);
    const result = await schedulePostAction(input({ localDateTime: "2027-03-14T02:30", timezone: NEW_YORK }));
    expect(result).toMatchObject({
      ok: false,
      error: { code: "VALIDATION", message: expect.stringMatching(/does not exist in America\/New_York because the clocks change/) },
    });
    expect(result.ok ? null : result.error.fieldErrors?.localDateTime).toBeTruthy();
    expect(supabase.rpc).not.toHaveBeenCalled();
  });

  it("uses the first occurrence of a local time that happens twice and reports the exact offset", async () => {
    const supabase = fakeSupabase({}, rpcs());
    actAs("editor", supabase);
    const result = await schedulePostAction(input({ localDateTime: "2027-11-07T01:30", timezone: NEW_YORK }));
    expect(result).toMatchObject({
      ok: true,
      data: {
        postId: POST,
        scheduledAt: "2027-11-07T05:30:00.000Z", // 01:30 EDT, not 06:30Z (EST)
        timezone: NEW_YORK,
        offsetLabel: "UTC-04:00",
        ambiguous: true,
        confirmation: expect.stringContaining("(America/New_York, UTC-04:00)"),
      },
    });
    expect(supabase.rpc).toHaveBeenCalledWith("schedule_post", {
      p_post_id: POST,
      p_scheduled_at: "2027-11-07T05:30:00.000Z",
      p_timezone: NEW_YORK,
    });
  });

  it("converts the wall-clock time on the server with the zone's offset on that day", async () => {
    const supabase = fakeSupabase({}, rpcs());
    actAs("editor", supabase);
    const result = await schedulePostAction(input({ localDateTime: "2027-07-01T09:30", timezone: "Asia/Kolkata" }));
    expect(result).toMatchObject({ ok: true, data: { scheduledAt: "2027-07-01T04:00:00.000Z", offsetLabel: "UTC+05:30", ambiguous: false } });
  });

  it("blocks a post with validation errors and names the platforms", async () => {
    mocks.validateStoredPost.mockResolvedValue({
      postIssues: [],
      variants: [{ accountId: "a", platform: "instagram", accountName: "Acme", issues: [{ code: "media_required", severity: "error" }] }],
      hasErrors: true,
    });
    const supabase = fakeSupabase({}, rpcs());
    actAs("editor", supabase);
    const result = await schedulePostAction(input());
    expect(result).toMatchObject({ ok: false, error: { code: "VALIDATION", message: expect.stringContaining("instagram") } });
    expect(supabase.rpc).not.toHaveBeenCalled();
    expect(mocks.assertWithinLimit).not.toHaveBeenCalled();
  });

  it("answers INTERNAL when the post cannot be checked", async () => {
    mocks.validateStoredPost.mockRejectedValue(new Error("db"));
    actAs("editor", fakeSupabase({}, rpcs()));
    expect(await schedulePostAction(input())).toMatchObject({ ok: false, error: { code: "INTERNAL" } });
  });

  it("stops at the plan limit before calling the database function", async () => {
    mocks.assertWithinLimit.mockResolvedValue({ ok: false, error: { code: "LIMIT_REACHED", message: "The Free plan allows 10 scheduled posts this month" } });
    const supabase = fakeSupabase({}, rpcs());
    actAs("editor", supabase);
    expect(await schedulePostAction(input())).toMatchObject({ ok: false, error: { code: "LIMIT_REACHED" } });
    expect(mocks.assertWithinLimit).toHaveBeenCalledWith(expect.anything(), "scheduled_posts");
    expect(supabase.rpc).not.toHaveBeenCalled();
  });

  it("maps the database's own limit refusal (a race with another scheduler)", async () => {
    const supabase = fakeSupabase({}, rpcs({ schedule_post: { error: { message: "LIMIT_REACHED", details: "max_scheduled_posts_per_month" } } }));
    actAs("editor", supabase);
    expect(await schedulePostAction(input())).toMatchObject({ ok: false, error: { code: "LIMIT_REACHED" } });
    expect(mocks.logActivity).not.toHaveBeenCalled();
  });

  it("sends a draft of a workspace that requires approval to the approval path", async () => {
    const supabase = fakeSupabase({}, rpcs());
    actAs("editor", supabase, { approvalRequired: true });
    const result = await schedulePostAction(input());
    expect(result).toMatchObject({ ok: false, error: { code: "FORBIDDEN", message: expect.stringMatching(/approval/) } });
    expect(supabase.rpc).not.toHaveBeenCalled();
  });

  it("schedules an approved post of a workspace that requires approval", async () => {
    mocks.loadPostRow.mockResolvedValue(post("approved"));
    const supabase = fakeSupabase({}, rpcs());
    actAs("editor", supabase, { approvalRequired: true });
    expect(await schedulePostAction(input())).toMatchObject({ ok: true });
  });

  it.each(["scheduled", "publishing", "published", "pending_approval"])("refuses a post that is %s", async (status) => {
    mocks.loadPostRow.mockResolvedValue(post(status));
    const supabase = fakeSupabase({}, rpcs());
    actAs("editor", supabase);
    expect(await schedulePostAction(input())).toMatchObject({ ok: false, error: { code: "CONFLICT" } });
    expect(supabase.rpc).not.toHaveBeenCalled();
  });

  it("schedules, audits and revalidates the lists", async () => {
    const supabase = fakeSupabase({}, rpcs());
    actAs("editor", supabase);
    const result = await schedulePostAction(input());

    expect(result).toMatchObject({ ok: true, data: { postId: POST, scheduledAt: "2026-12-01T09:30:00.000Z", ambiguous: false } });
    expect(mocks.validateStoredPost).toHaveBeenCalledWith(expect.anything(), POST);
    expect(supabase.rpc).toHaveBeenCalledWith("schedule_post", {
      p_post_id: POST,
      p_scheduled_at: "2026-12-01T09:30:00.000Z",
      p_timezone: "Europe/London",
    });
    expect(mocks.logActivity).toHaveBeenCalledWith(
      expect.anything(),
      "post.scheduled",
      { type: "post", id: POST },
      expect.objectContaining({ scheduled_at: "2026-12-01T09:30:00.000Z", timezone: "Europe/London", utc_offset: "UTC+00:00" }),
    );
    expect(mocks.revalidatePath).toHaveBeenCalledWith("/w/acme/calendar");
    expect(mocks.schedulePublishRun).not.toHaveBeenCalled();
  });

  it("explains an account that must be reconnected", async () => {
    const supabase = fakeSupabase({}, rpcs({ schedule_post: { error: { message: "CONFLICT", details: "account_not_ready" } } }));
    actAs("editor", supabase);
    expect(await schedulePostAction(input())).toMatchObject({ ok: false, error: { code: "CONFLICT", message: expect.stringMatching(/reconnect/) } });
  });
});

describe("reschedulePostAction", () => {
  beforeEach(() => mocks.loadPostRow.mockResolvedValue(post("scheduled")));

  it("answers UNAUTHENTICATED, FORBIDDEN and VALIDATION like scheduling", async () => {
    state.signedIn = false;
    expect(await reschedulePostAction(input())).toMatchObject({ ok: false, error: { code: "UNAUTHENTICATED" } });
    const supabase = fakeSupabase({}, rpcs());
    actAs("contributor", supabase);
    expect(await reschedulePostAction(input())).toMatchObject({ ok: false, error: { code: "FORBIDDEN" } });
    actAs("editor", supabase);
    expect(await reschedulePostAction(input({ localDateTime: "tomorrow" }))).toMatchObject({ ok: false, error: { code: "VALIDATION" } });
    expect(await reschedulePostAction(input({ localDateTime: "2026-11-30T10:01" }))).toMatchObject({ ok: false, error: { code: "VALIDATION" } });
    expect(supabase.rpc).not.toHaveBeenCalled();
  });

  it("moves a scheduled post and audits it", async () => {
    const supabase = fakeSupabase({}, rpcs());
    actAs("editor", supabase);
    const result = await reschedulePostAction(input({ localDateTime: "2026-12-05T14:00" }));
    expect(result).toMatchObject({ ok: true, data: { scheduledAt: "2026-12-05T14:00:00.000Z" } });
    expect(supabase.rpc).toHaveBeenCalledWith("reschedule_post", {
      p_post_id: POST,
      p_scheduled_at: "2026-12-05T14:00:00.000Z",
      p_timezone: "Europe/London",
    });
    expect(mocks.logActivity).toHaveBeenCalledWith(expect.anything(), "post.rescheduled", { type: "post", id: POST }, expect.anything());
  });

  it("refuses a post that is not scheduled", async () => {
    mocks.loadPostRow.mockResolvedValue(post("published"));
    const supabase = fakeSupabase({}, rpcs());
    actAs("editor", supabase);
    expect(await reschedulePostAction(input())).toMatchObject({ ok: false, error: { code: "CONFLICT" } });
    expect(supabase.rpc).not.toHaveBeenCalled();
  });

  it("explains a post whose publishing has already started", async () => {
    const supabase = fakeSupabase({}, rpcs({ reschedule_post: { error: { message: "CONFLICT", details: "no_pending_jobs" } } }));
    actAs("editor", supabase);
    expect(await reschedulePostAction(input())).toMatchObject({ ok: false, error: { code: "CONFLICT", message: expect.stringMatching(/no longer be moved/) } });
    expect(mocks.logActivity).not.toHaveBeenCalled();
  });
});

describe("cancelScheduledPostAction", () => {
  const cancelInput = { workspaceSlug: "acme", postId: POST };

  it("answers UNAUTHENTICATED, FORBIDDEN and VALIDATION", async () => {
    state.signedIn = false;
    expect(await cancelScheduledPostAction(cancelInput)).toMatchObject({ ok: false, error: { code: "UNAUTHENTICATED" } });
    const supabase = fakeSupabase({}, rpcs());
    actAs("viewer", supabase);
    expect(await cancelScheduledPostAction(cancelInput)).toMatchObject({ ok: false, error: { code: "FORBIDDEN" } });
    actAs("admin", supabase);
    expect(await cancelScheduledPostAction({ workspaceSlug: "acme", postId: "nope" })).toMatchObject({ ok: false, error: { code: "VALIDATION" } });
    expect(supabase.rpc).not.toHaveBeenCalled();
  });

  it("cancels and audits", async () => {
    mocks.loadPostRow.mockResolvedValue(post("scheduled"));
    const supabase = fakeSupabase({}, rpcs());
    actAs("editor", supabase);
    expect(await cancelScheduledPostAction(cancelInput)).toEqual({ ok: true, data: undefined });
    expect(supabase.rpc).toHaveBeenCalledWith("cancel_scheduled_post", { p_post_id: POST });
    expect(mocks.logActivity).toHaveBeenCalledWith(expect.anything(), "post.schedule_cancelled", { type: "post", id: POST }, expect.anything());
  });

  it("answers CONFLICT while the post is being published", async () => {
    const supabase = fakeSupabase({}, rpcs({ cancel_scheduled_post: { error: { message: "CONFLICT", details: "job_processing" } } }));
    actAs("editor", supabase);
    expect(await cancelScheduledPostAction(cancelInput)).toMatchObject({ ok: false, error: { code: "CONFLICT", message: expect.stringMatching(/right now/) } });
    expect(mocks.logActivity).not.toHaveBeenCalled();
  });
});

describe("publishNowAction", () => {
  const publishInput = { workspaceSlug: "acme", postId: POST };

  it("answers UNAUTHENTICATED, FORBIDDEN and VALIDATION and starts nothing", async () => {
    state.signedIn = false;
    expect(await publishNowAction(publishInput)).toMatchObject({ ok: false, error: { code: "UNAUTHENTICATED" } });
    const supabase = fakeSupabase({}, rpcs());
    actAs("contributor", supabase);
    expect(await publishNowAction(publishInput)).toMatchObject({ ok: false, error: { code: "FORBIDDEN" } });
    actAs("editor", supabase);
    expect(await publishNowAction({ workspaceSlug: "acme", postId: "x" })).toMatchObject({ ok: false, error: { code: "VALIDATION" } });
    expect(supabase.rpc).not.toHaveBeenCalled();
    expect(mocks.schedulePublishRun).not.toHaveBeenCalled();
  });

  it("queues the post for now through the scheduling function and starts the one publisher", async () => {
    const supabase = fakeSupabase({}, rpcs());
    actAs("editor", supabase);
    expect(await publishNowAction(publishInput)).toEqual({ ok: true, data: { postId: POST } });
    expect(supabase.rpc).toHaveBeenCalledWith("schedule_post", {
      p_post_id: POST,
      p_scheduled_at: NOW.toISOString(),
      p_timezone: "Europe/London",
    });
    expect(mocks.schedulePublishRun).toHaveBeenCalledWith({ kind: "publish_now", postId: POST });
    expect(mocks.logActivity).toHaveBeenCalledWith(expect.anything(), "post.publish_requested", { type: "post", id: POST }, expect.anything());
  });

  it("does not start the publisher when the post is not valid, over the limit or refused", async () => {
    const supabase = fakeSupabase({}, rpcs({ schedule_post: { error: { message: "CONFLICT", details: "account_not_ready" } } }));
    actAs("editor", supabase);

    mocks.validateStoredPost.mockResolvedValueOnce({ postIssues: [{ code: "no_accounts", message: "Select an account", severity: "error" }], variants: [], hasErrors: true });
    expect(await publishNowAction(publishInput)).toMatchObject({ ok: false, error: { code: "VALIDATION", message: "Select an account" } });

    mocks.assertWithinLimit.mockResolvedValueOnce({ ok: false, error: { code: "LIMIT_REACHED", message: "limit" } });
    expect(await publishNowAction(publishInput)).toMatchObject({ ok: false, error: { code: "LIMIT_REACHED" } });

    expect(await publishNowAction(publishInput)).toMatchObject({ ok: false, error: { code: "CONFLICT" } });
    expect(mocks.schedulePublishRun).not.toHaveBeenCalled();
  });

  it("uses the approval path for a draft of a workspace that requires approval", async () => {
    const supabase = fakeSupabase({}, rpcs());
    actAs("owner", supabase, { approvalRequired: true });
    expect(await publishNowAction(publishInput)).toMatchObject({ ok: false, error: { code: "FORBIDDEN" } });
    expect(mocks.schedulePublishRun).not.toHaveBeenCalled();
  });
});

describe("retryVariantAction", () => {
  const retryInput = { workspaceSlug: "acme", variantId: VARIANT };
  const variantRow: FakeResult = { data: { id: VARIANT, post_id: POST } };

  it("answers UNAUTHENTICATED, FORBIDDEN and VALIDATION", async () => {
    state.signedIn = false;
    expect(await retryVariantAction(retryInput)).toMatchObject({ ok: false, error: { code: "UNAUTHENTICATED" } });
    const supabase = fakeSupabase({ post_variants: variantRow }, rpcs());
    actAs("contributor", supabase);
    expect(await retryVariantAction(retryInput)).toMatchObject({ ok: false, error: { code: "FORBIDDEN" } });
    actAs("editor", supabase);
    expect(await retryVariantAction({ workspaceSlug: "acme", variantId: "1" })).toMatchObject({ ok: false, error: { code: "VALIDATION" } });
    expect(supabase.rpc).not.toHaveBeenCalled();
  });

  it("answers NOT_FOUND for a variant of another workspace without calling the database function", async () => {
    const supabase = fakeSupabase({ post_variants: { data: null } }, rpcs());
    actAs("editor", supabase);
    expect(await retryVariantAction(retryInput)).toMatchObject({ ok: false, error: { code: "NOT_FOUND" } });
    expect(supabase.queriesFor("post_variants")[0]?.has("eq", "workspace_id", TEST_IDS.workspace)).toBe(true);
    expect(supabase.rpc).not.toHaveBeenCalled();
  });

  it("queues a fresh job, audits and starts the publisher", async () => {
    const supabase = fakeSupabase({ post_variants: variantRow }, rpcs());
    actAs("editor", supabase);
    expect(await retryVariantAction(retryInput)).toEqual({ ok: true, data: undefined });
    expect(supabase.rpc).toHaveBeenCalledWith("retry_post_variant", { p_variant_id: VARIANT });
    expect(mocks.logActivity).toHaveBeenCalledWith(
      expect.anything(),
      "post.publish_retried",
      { type: "post", id: POST },
      { variant_id: VARIANT, job_id: JOB },
    );
    expect(mocks.schedulePublishRun).toHaveBeenCalledWith({ kind: "manual_retry", variantIds: [VARIANT] });
  });

  it("answers CONFLICT for a target that did not fail", async () => {
    const supabase = fakeSupabase({ post_variants: variantRow }, rpcs({ retry_post_variant: { error: { message: "CONFLICT", details: "variant_not_failed" } } }));
    actAs("editor", supabase);
    expect(await retryVariantAction(retryInput)).toMatchObject({ ok: false, error: { code: "CONFLICT" } });
    expect(mocks.schedulePublishRun).not.toHaveBeenCalled();
  });
});

describe("resolveVerificationAction", () => {
  const variantRow: FakeResult = { data: { id: VARIANT, post_id: POST } };
  const resolveInput = (overrides: Record<string, unknown> = {}) => ({
    workspaceSlug: "acme",
    variantId: VARIANT,
    resolution: "published" as const,
    ...overrides,
  });

  it("answers UNAUTHENTICATED, FORBIDDEN and VALIDATION", async () => {
    state.signedIn = false;
    expect(await resolveVerificationAction(resolveInput())).toMatchObject({ ok: false, error: { code: "UNAUTHENTICATED" } });
    const supabase = fakeSupabase({ post_variants: variantRow }, rpcs());
    actAs("contributor", supabase);
    expect(await resolveVerificationAction(resolveInput())).toMatchObject({ ok: false, error: { code: "FORBIDDEN" } });
    actAs("editor", supabase);
    expect(await resolveVerificationAction(resolveInput({ resolution: "ignore" }) as never)).toMatchObject({ ok: false, error: { code: "VALIDATION" } });
    expect(await resolveVerificationAction(resolveInput({ externalPostUrl: "javascript:alert(1)" }))).toMatchObject({
      ok: false,
      error: { code: "VALIDATION" },
    });
    expect(supabase.rpc).not.toHaveBeenCalled();
  });

  it("records a manual 'published' with the link and audits it as manual", async () => {
    const supabase = fakeSupabase({ post_variants: variantRow }, rpcs());
    actAs("editor", supabase);
    const result = await resolveVerificationAction(resolveInput({ externalPostUrl: "https://facebook.example/posts/1" }));
    expect(result).toEqual({ ok: true, data: undefined });
    expect(supabase.rpc).toHaveBeenCalledWith("resolve_variant_verification", {
      p_variant_id: VARIANT,
      p_resolution: "published",
      p_external_post_url: "https://facebook.example/posts/1",
    });
    expect(mocks.logActivity).toHaveBeenCalledWith(
      expect.anything(),
      "post.marked_published",
      { type: "post", id: POST },
      { variant_id: VARIANT, manual: true, has_link: true },
    );
    expect(mocks.schedulePublishRun).not.toHaveBeenCalled();
  });

  it("'retry' queues a fresh job and starts the publisher", async () => {
    const supabase = fakeSupabase({ post_variants: variantRow }, rpcs());
    actAs("editor", supabase);
    expect(await resolveVerificationAction(resolveInput({ resolution: "retry" }))).toEqual({ ok: true, data: undefined });
    expect(supabase.rpc).toHaveBeenCalledWith("resolve_variant_verification", { p_variant_id: VARIANT, p_resolution: "retry" });
    expect(mocks.logActivity).toHaveBeenCalledWith(expect.anything(), "post.verification_retried", expect.anything(), expect.anything());
    expect(mocks.schedulePublishRun).toHaveBeenCalledWith({ kind: "manual_retry", variantIds: [VARIANT] });
  });

  it("answers NOT_FOUND for a variant of another workspace and CONFLICT when nothing waits", async () => {
    const missing = fakeSupabase({ post_variants: { data: null } }, rpcs());
    actAs("editor", missing);
    expect(await resolveVerificationAction(resolveInput())).toMatchObject({ ok: false, error: { code: "NOT_FOUND" } });
    expect(missing.rpc).not.toHaveBeenCalled();

    const settled = fakeSupabase(
      { post_variants: variantRow },
      rpcs({ resolve_variant_verification: { error: { message: "CONFLICT", details: "variant_not_awaiting_verification" } } }),
    );
    actAs("editor", settled);
    expect(await resolveVerificationAction(resolveInput())).toMatchObject({ ok: false, error: { code: "CONFLICT" } });
    expect(mocks.logActivity).not.toHaveBeenCalled();
  });
});

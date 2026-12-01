import { beforeEach, describe, expect, it, vi } from "vitest";

import { authorizeWith, fakeContext, fakeSupabase, TEST_IDS, type AuthState, type FakeResult } from "@/features/workspaces/test-support";
import type { Role } from "@/lib/dal/permissions";
import { trainPredictionModel } from "@/lib/prediction";
import { makeSyntheticPosts, plantedEffect, SYNTHETIC_AS_OF } from "@/lib/prediction/synthetic.fixture";

import { predictDraftAction } from "./actions";

const ACCOUNT_ID = "aaaaaaaa-0000-4000-8000-0000000000a1";
const VARIANT_ID = "aaaaaaaa-0000-4000-8000-000000000204";
const POST_ID = "aaaaaaaa-0000-4000-8000-000000000104";
const MODEL_ID = "eeeeeeee-0000-4000-8000-0000000000e1";
const RESULT_ID = "ffffffff-0000-4000-8000-0000000000f1";

const mocks = vi.hoisted(() => ({
  getSession: vi.fn(),
  authorizeAction: vi.fn(),
  rateLimit: vi.fn(),
  logActivity: vi.fn(),
  storePredictionResult: vi.fn(),
}));

vi.mock("@/lib/dal/session", () => ({ getSession: mocks.getSession }));
vi.mock("@/lib/dal/workspace", () => ({
  authorizeAction: mocks.authorizeAction,
  requireWorkspacePermission: vi.fn(),
}));
vi.mock("@/lib/security/rate-limit", () => ({ rateLimit: mocks.rateLimit }));
vi.mock("@/lib/audit/log", () => ({ logActivity: mocks.logActivity }));
vi.mock("@/lib/logger", () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));
vi.mock("./worker", () => ({ storePredictionResult: mocks.storePredictionResult }));

const VALID = { socialAccountId: ACCOUNT_ID, text: "Hello #launch", mediaType: "image" };

function activeModelRow() {
  const posts = makeSyntheticPosts({ count: 200, seed: 5, logEffect: plantedEffect, tuesdayEveningShare: 0.15 });
  const trained = trainPredictionModel(posts, { asOf: SYNTHETIC_AS_OF });
  if (trained.status !== "ready") throw new Error("the fixture must train");
  return {
    id: MODEL_ID,
    social_account_id: ACCOUNT_ID,
    version: 4,
    status: "active",
    trained_at: "2026-06-30T03:00:00.000Z",
    training_sample_size: trained.training_sample_size,
    training_range: "[2026-01-10,2026-06-30)",
    parameters: JSON.parse(JSON.stringify(trained.parameters)),
    evaluation: JSON.parse(JSON.stringify(trained.evaluation)),
  };
}

const ACCOUNT_ROW: FakeResult = { data: { id: ACCOUNT_ID, platform: "instagram" } };

function signIn(role: Role, tables: Record<string, FakeResult | FakeResult[]>) {
  const supabase = fakeSupabase(tables);
  const state: AuthState = { signedIn: true, ctx: fakeContext(role, supabase.client) };
  mocks.getSession.mockResolvedValue({ id: TEST_IDS.user, email: "viewer@acme.test", aal: "aal1" });
  mocks.authorizeAction.mockImplementation(authorizeWith(state));
  return supabase;
}

/** Every number that appears anywhere in a value. */
function numbersIn(value: unknown): number[] {
  if (typeof value === "number") return [value];
  if (Array.isArray(value)) return value.flatMap(numbersIn);
  if (value && typeof value === "object") return Object.values(value).flatMap(numbersIn);
  return [];
}

beforeEach(() => {
  for (const mock of Object.values(mocks)) mock.mockReset();
  mocks.rateLimit.mockResolvedValue({ allowed: true, retryAfterSeconds: 0 });
  mocks.logActivity.mockResolvedValue(true);
  mocks.storePredictionResult.mockResolvedValue(RESULT_ID);
});

describe("predictDraftAction: guards", () => {
  it("refuses a signed-out caller before looking at anything", async () => {
    mocks.getSession.mockResolvedValue(null);

    const result = await predictDraftAction("acme", VALID);

    expect(result).toEqual({ ok: false, error: { code: "UNAUTHENTICATED", message: "Sign in to continue." } });
    expect(mocks.authorizeAction).not.toHaveBeenCalled();
    expect(mocks.storePredictionResult).not.toHaveBeenCalled();
  });

  it.each([
    ["nothing", undefined],
    ["a string", "predict this"],
    ["an account id that is not a UUID", { ...VALID, socialAccountId: "1 or 1=1" }],
    ["an unknown media type", { ...VALID, mediaType: "hologram" }],
    ["a missing text", { socialAccountId: ACCOUNT_ID, mediaType: "none" }],
    ["a text that is too long", { ...VALID, text: "x".repeat(20_001) }],
    ["a malformed planned time", { ...VALID, localDateTime: "tomorrow at nine" }],
    ["two planned times", { ...VALID, localDateTime: "2026-07-01T09:00", publishAt: "2026-07-01T09:00:00Z" }],
    ["a variant id that is not a UUID", { ...VALID, postVariantId: "42" }],
  ])("rejects %s as invalid input without touching the database", async (_label, input) => {
    const supabase = signIn("editor", {});

    const result = await predictDraftAction("acme", input);

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("VALIDATION");
    expect(mocks.authorizeAction).not.toHaveBeenCalled();
    expect(supabase.from).not.toHaveBeenCalled();
    expect(mocks.storePredictionResult).not.toHaveBeenCalled();
  });

  it("rejects a workspace slug that is not a slug", async () => {
    signIn("editor", {});

    const result = await predictDraftAction("Not A Slug", VALID);

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("VALIDATION");
    expect(mocks.authorizeAction).not.toHaveBeenCalled();
  });

  it("answers NOT_FOUND for a workspace the caller is not a member of", async () => {
    const supabase = signIn("owner", {});

    const result = await predictDraftAction("globex", VALID);

    expect(result).toEqual({ ok: false, error: { code: "NOT_FOUND", message: "Workspace not found." } });
    expect(mocks.authorizeAction).toHaveBeenCalledWith("globex", "predictions.read");
    expect(supabase.from).not.toHaveBeenCalled();
  });

  it("passes on FORBIDDEN when the role lacks the permission", async () => {
    const supabase = signIn("viewer", {});
    mocks.authorizeAction.mockResolvedValue({
      ok: false,
      error: { code: "FORBIDDEN", message: "Your role does not allow this action." },
    });

    const result = await predictDraftAction("acme", VALID);

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("FORBIDDEN");
    expect(supabase.from).not.toHaveBeenCalled();
    expect(mocks.rateLimit).not.toHaveBeenCalled();
    expect(mocks.storePredictionResult).not.toHaveBeenCalled();
  });

  it("is rate limited per user", async () => {
    const supabase = signIn("viewer", {});
    mocks.rateLimit.mockResolvedValue({ allowed: false, retryAfterSeconds: 42 });

    const result = await predictDraftAction("acme", VALID);

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe("RATE_LIMITED");
      expect(result.error.retryAfterSeconds).toBe(42);
    }
    // Its own rule: estimates do not use up the allowance of the AI writing features.
    expect(mocks.rateLimit).toHaveBeenCalledWith("predictDraft", TEST_IDS.user);
    expect(supabase.from).not.toHaveBeenCalled();
  });

  it("answers NOT_FOUND for an account that is not in the workspace", async () => {
    const supabase = signIn("viewer", { social_accounts: { data: null } });

    const result = await predictDraftAction("acme", VALID);

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("NOT_FOUND");
    const [lookup] = supabase.queriesFor("social_accounts");
    expect(lookup?.has("eq", "workspace_id", TEST_IDS.workspace)).toBe(true);
    expect(lookup?.has("eq", "id", ACCOUNT_ID)).toBe(true);
    expect(mocks.storePredictionResult).not.toHaveBeenCalled();
  });

  it("does not link a variant of another account or workspace", async () => {
    const supabase = signIn("editor", { social_accounts: ACCOUNT_ROW, post_variants: { data: null } });

    const result = await predictDraftAction("acme", { ...VALID, postVariantId: VARIANT_ID });

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("NOT_FOUND");
    const [lookup] = supabase.queriesFor("post_variants");
    expect(lookup?.has("eq", "workspace_id", TEST_IDS.workspace)).toBe(true);
    expect(lookup?.has("eq", "social_account_id", ACCOUNT_ID)).toBe(true);
    expect(mocks.storePredictionResult).not.toHaveBeenCalled();
  });
});

describe("predictDraftAction: not enough data", () => {
  it("answers with the two post counts and no other number when there is no active model", async () => {
    const supabase = signIn("viewer", {
      social_accounts: ACCOUNT_ROW,
      prediction_models: [
        { data: null },
        { data: { status: "insufficient_data", training_sample_size: 12, trained_at: "2026-06-30T03:00:00.000Z" } },
      ],
    });

    const result = await predictDraftAction("acme", VALID);

    expect(result).toEqual({ ok: true, data: { status: "insufficient_data", required: 30, available: 12 } });
    expect(numbersIn(result).sort()).toEqual([12, 30]);
    // Only the account's ACTIVE model of this workspace is asked for.
    const [active] = supabase.queriesFor("prediction_models");
    expect(active?.has("eq", "status", "active")).toBe(true);
    expect(active?.has("eq", "workspace_id", TEST_IDS.workspace)).toBe(true);
    expect(active?.has("eq", "social_account_id", ACCOUNT_ID)).toBe(true);
    expect(mocks.storePredictionResult).not.toHaveBeenCalled();
    expect(mocks.logActivity).not.toHaveBeenCalled();
  });

  it("does not claim a post count for an account that was never trained", async () => {
    signIn("viewer", { social_accounts: ACCOUNT_ROW, prediction_models: [{ data: null }, { data: null }] });

    const result = await predictDraftAction("acme", VALID);

    expect(result).toEqual({ ok: true, data: { status: "insufficient_data", required: 30, available: null } });
  });

  it("does not use a retired model", async () => {
    signIn("viewer", {
      social_accounts: ACCOUNT_ROW,
      prediction_models: [
        { data: null },
        { data: { status: "retired", training_sample_size: 200, trained_at: "2026-06-30T03:00:00.000Z" } },
      ],
    });

    const result = await predictDraftAction("acme", VALID);

    expect(result).toEqual({ ok: true, data: { status: "insufficient_data", required: 30, available: null } });
    expect(mocks.storePredictionResult).not.toHaveBeenCalled();
  });

  it("shows no numbers from a stored model that cannot be read", async () => {
    signIn("viewer", {
      social_accounts: ACCOUNT_ROW,
      prediction_models: [{ data: { ...activeModelRow(), evaluation: { mae: "small" } } }, { data: { status: "active" } }],
    });

    const result = await predictDraftAction("acme", VALID);

    expect(result).toEqual({ ok: true, data: { status: "insufficient_data", required: 30, available: null } });
    expect(mocks.storePredictionResult).not.toHaveBeenCalled();
  });
});

describe("predictDraftAction: estimate", () => {
  it("gives a viewer the estimate without storing a row or an audit entry", async () => {
    signIn("viewer", { social_accounts: ACCOUNT_ROW, prediction_models: { data: activeModelRow() } });

    const result = await predictDraftAction("acme", { ...VALID, publishAt: "2026-07-07T18:30:00Z" });

    expect(result.ok).toBe(true);
    if (!result.ok || result.data.status !== "ready") throw new Error("expected an estimate");
    expect(result.data.prediction).toMatchObject({ id: null, socialAccountId: ACCOUNT_ID, modelId: MODEL_ID, isEstimate: true });
    expect(result.data.prediction.metrics.length).toBeGreaterThan(0);
    // A role that can only read adds no data to the workspace.
    expect(mocks.storePredictionResult).not.toHaveBeenCalled();
    expect(mocks.logActivity).not.toHaveBeenCalled();
  });

  it("returns a labelled estimate from the active model and stores it", async () => {
    const model = activeModelRow();
    signIn("contributor", { social_accounts: ACCOUNT_ROW, prediction_models: { data: model } });

    const result = await predictDraftAction("acme", { ...VALID, publishAt: "2026-07-07T18:30:00Z" });

    expect(result.ok).toBe(true);
    if (!result.ok || result.data.status !== "ready") throw new Error("expected an estimate");
    const { prediction } = result.data;
    expect(prediction).toMatchObject({
      id: RESULT_ID,
      socialAccountId: ACCOUNT_ID,
      modelId: MODEL_ID,
      modelVersion: 4,
      isEstimate: true,
    });
    expect(prediction.sampleSize).toBeGreaterThanOrEqual(30);
    expect(["low", "medium", "high"]).toContain(prediction.confidenceLabel);
    // Europe/London in July is UTC+1: 18:30 UTC is 19:30 on a Tuesday.
    expect(prediction.features).toMatchObject({ weekday: "tue", hour: 19, media_type: "image", platform: "instagram" });
    const impressions = prediction.metrics.find((metric) => metric.key === "impressions");
    expect(impressions?.value).toBeGreaterThan(0);
    expect(impressions?.low).not.toBeNull();
    expect(impressions?.high).not.toBeNull();

    expect(mocks.storePredictionResult).toHaveBeenCalledTimes(1);
    expect(mocks.storePredictionResult.mock.calls[0]?.[0]).toMatchObject({
      // From the verified context, not from the input.
      workspaceId: TEST_IDS.workspace,
      socialAccountId: ACCOUNT_ID,
      modelId: MODEL_ID,
      postId: null,
      postVariantId: null,
    });
    expect(mocks.logActivity).toHaveBeenCalledWith(
      expect.anything(),
      "prediction.created",
      { type: "prediction_result", id: RESULT_ID },
      expect.objectContaining({ model_id: MODEL_ID }),
    );
  });

  it("reads a typed date and time in the workspace time zone", async () => {
    signIn("viewer", { social_accounts: ACCOUNT_ROW, prediction_models: { data: activeModelRow() } });

    const result = await predictDraftAction("acme", { ...VALID, localDateTime: "2026-07-08T09:15" });

    if (!result.ok || result.data.status !== "ready") throw new Error("expected an estimate");
    expect(result.data.prediction.features).toMatchObject({ weekday: "wed", hour: 9 });
  });

  it("refuses a local time that does not exist in the workspace time zone", async () => {
    signIn("viewer", { social_accounts: ACCOUNT_ROW, prediction_models: { data: activeModelRow() } });

    // Clocks in Europe/London jump from 01:00 to 02:00 on 29 March 2026.
    const result = await predictDraftAction("acme", { ...VALID, localDateTime: "2026-03-29T01:30" });

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("VALIDATION");
    expect(mocks.storePredictionResult).not.toHaveBeenCalled();
  });

  it("links a saved variant of the same account so the real result can be compared later", async () => {
    signIn("editor", {
      social_accounts: ACCOUNT_ROW,
      post_variants: { data: { id: VARIANT_ID, post_id: POST_ID } },
      prediction_models: { data: activeModelRow() },
    });

    await predictDraftAction("acme", { ...VALID, postVariantId: VARIANT_ID });

    expect(mocks.storePredictionResult.mock.calls[0]?.[0]).toMatchObject({ postId: POST_ID, postVariantId: VARIANT_ID });
  });

  it("still returns the estimate, without an id, when it could not be stored", async () => {
    signIn("viewer", { social_accounts: ACCOUNT_ROW, prediction_models: { data: activeModelRow() } });
    mocks.storePredictionResult.mockResolvedValue(null);

    const result = await predictDraftAction("acme", VALID);

    if (!result.ok || result.data.status !== "ready") throw new Error("expected an estimate");
    expect(result.data.prediction.id).toBeNull();
  });

  it("answers INTERNAL without details when the model cannot be read from the database", async () => {
    signIn("viewer", {
      social_accounts: ACCOUNT_ROW,
      prediction_models: { error: { message: "permission denied for table prediction_models", code: "42501" } },
    });

    const result = await predictDraftAction("acme", VALID);

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe("INTERNAL");
      expect(result.error.message).not.toContain("permission denied");
    }
  });
});

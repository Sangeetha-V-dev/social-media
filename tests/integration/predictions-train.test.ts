import { randomInt } from "node:crypto";

import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { getActiveModels, getBestTimes, getModelQuality, listRecentPredictions } from "@/features/predictions/queries";
import { runTrainPredictions, storePredictionResult } from "@/features/predictions/worker";
import { baselineParametersSchema, modelEvaluationSchema, predictPost, type TrainingPost } from "@/lib/prediction";
import { featuresFor, makeSyntheticPosts, plantedEffect } from "@/lib/prediction/synthetic.fixture";
import type { Database } from "@/types/database.types";

/**
 * The train-predictions job and the prediction queries against the local Supabase stack.
 *
 * Two accounts are created in the seeded workspace `globex`: one with 60 published posts
 * that have synthetic 7-day snapshots, one with 5. The job is restricted to these two
 * accounts, so no other row of the shared database is touched. The secret key of the local
 * stack is used to set up and clean up the rows of this test only.
 */

const GLOBEX_ID = "bbbbbbbb-0000-4000-8000-000000000001";
const GLOBEX_OWNER_ID = "b0000000-0000-4000-8000-000000000001";
const PASSWORD = "SocialFlow-Local-1!";
const DAY = 86_400_000;
const seed = String(randomInt(100_000, 999_999));

const state = vi.hoisted(() => ({ ctx: null as unknown }));

// The queries normally get their context from the request cookies. Here it is a client
// signed in as a real seed user, so Row Level Security applies exactly as in the app.
vi.mock("@/lib/dal/workspace", () => ({
  requireWorkspacePermission: async () => state.ctx,
}));

type Db = SupabaseClient<Database>;

let admin: Db;
let richAccountId: string;
let poorAccountId: string;
const postIds: string[] = [];
let richVariantIds: string[] = [];

// The newest synthetic post is at least eight days old, so each one has had its seventh day.
const now = new Date();
const syntheticAsOf = new Date(now.getTime() - 8 * DAY);

function localEnv() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const publishableKey = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  const secretKey = process.env.SUPABASE_SECRET_KEY;
  if (!url || !publishableKey || !secretKey) throw new Error("The local Supabase environment is not set.");
  const host = new URL(url).hostname;
  if (host !== "127.0.0.1" && host !== "localhost") {
    throw new Error("Refusing to run against a Supabase URL that is not local.");
  }
  return { url, publishableKey, secretKey };
}

function jobContext() {
  const startedAt = Date.now();
  return { runId: crypto.randomUUID(), elapsedMs: () => Date.now() - startedAt };
}

async function createAccount(label: string): Promise<string> {
  const { data, error } = await admin
    .from("social_accounts")
    .insert({
      workspace_id: GLOBEX_ID,
      platform: "linkedin",
      account_type: "organization",
      external_account_id: `integration-predictions-${label}-${seed}`,
      display_name: `Integration predictions ${label} ${seed}`,
      status: "active",
    })
    .select("id")
    .single();
  if (error) throw new Error(`Could not create the test account: ${error.message}`);
  return data.id;
}

/** Inserts posts, their variants and one post snapshot each on the seventh day. Returns the variant ids, in order. */
async function insertHistory(accountId: string, posts: readonly TrainingPost[], label: string): Promise<string[]> {
  const insertedPosts = await admin
    .from("posts")
    .insert(
      posts.map((post, index) => ({
        workspace_id: GLOBEX_ID,
        author_id: GLOBEX_OWNER_ID,
        title: `Integration ${label} ${seed} #${index}`,
        content: post.features.text_length === "short" ? "Short caption #one" : `${"A longer caption. ".repeat(8)}#one #two`,
        status: "published",
        published_at: post.publishedAt,
      })),
    )
    .select("id, title");
  if (insertedPosts.error) throw new Error(`Could not create the test posts: ${insertedPosts.error.message}`);
  const idByTitle = new Map(insertedPosts.data.map((row) => [row.title, row.id]));
  const ids = posts.map((_, index) => idByTitle.get(`Integration ${label} ${seed} #${index}`) ?? "");
  postIds.push(...ids);

  const variants = await admin
    .from("post_variants")
    .insert(
      posts.map((post, index) => ({
        workspace_id: GLOBEX_ID,
        post_id: ids[index] ?? "",
        social_account_id: accountId,
        platform: "linkedin",
        status: "published",
        external_post_id: `integration-${label}-${seed}-${index}`,
        published_at: post.publishedAt,
      })),
    )
    .select("id, external_post_id");
  if (variants.error) throw new Error(`Could not create the test variants: ${variants.error.message}`);
  const variantByExternal = new Map(variants.data.map((row) => [row.external_post_id, row.id]));
  const variantIds = posts.map((_, index) => variantByExternal.get(`integration-${label}-${seed}-${index}`) ?? "");

  const snapshots = await admin.from("analytics_snapshots").insert(
    posts.map((post, index) => ({
      workspace_id: GLOBEX_ID,
      social_account_id: accountId,
      post_variant_id: variantIds[index] ?? "",
      scope: "post",
      platform: "linkedin",
      snapshot_date: new Date(Date.parse(post.publishedAt) + 7 * DAY).toISOString().slice(0, 10),
      impressions: post.metrics.impressions,
      likes: post.metrics.likes,
      comments_count: post.metrics.comments,
      engagement_rate: post.metrics.engagement_rate === null ? null : Math.round(post.metrics.engagement_rate * 1e5) / 1e5,
      raw_metrics: { synthetic: true },
    })),
  );
  if (snapshots.error) throw new Error(`Could not create the test snapshots: ${snapshots.error.message}`);
  return variantIds;
}

async function models(accountId: string) {
  const { data, error } = await admin
    .from("prediction_models")
    .select("id, workspace_id, version, status, training_sample_size, training_range, parameters, evaluation")
    .eq("social_account_id", accountId)
    .order("version", { ascending: true });
  if (error) throw new Error(error.message);
  return data;
}

beforeAll(async () => {
  const { url, publishableKey, secretKey } = localEnv();
  admin = createClient<Database>(url, secretKey, { auth: { persistSession: false, autoRefreshToken: false } });

  richAccountId = await createAccount("rich");
  poorAccountId = await createAccount("poor");

  const history = makeSyntheticPosts({
    count: 60,
    seed: 21,
    logEffect: plantedEffect,
    days: 150,
    asOf: syntheticAsOf,
  });
  richVariantIds = await insertHistory(richAccountId, history, "rich");
  await insertHistory(poorAccountId, history.slice(0, 5), "poor");

  const owner = createClient<Database>(url, publishableKey, { auth: { persistSession: false, autoRefreshToken: false } });
  const signIn = await owner.auth.signInWithPassword({ email: "owner@globex.test", password: PASSWORD });
  if (signIn.error) throw new Error(`Could not sign in: ${signIn.error.message}`);
  state.ctx = { supabase: owner, workspace: { id: GLOBEX_ID, slug: "globex", timezone: "UTC" }, role: "owner" };
});

afterAll(async () => {
  if (!admin) return;
  const accountIds = [richAccountId, poorAccountId].filter(Boolean);
  if (accountIds.length > 0) {
    // Results first: a model that still has stored estimates cannot be deleted.
    await admin.from("prediction_results").delete().in("social_account_id", accountIds);
    await admin.from("prediction_models").delete().in("social_account_id", accountIds);
  }
  for (let index = 0; index < postIds.length; index += 50) {
    await admin.from("posts").delete().in("id", postIds.slice(index, index + 50)).eq("workspace_id", GLOBEX_ID);
  }
  if (accountIds.length > 0) await admin.from("social_accounts").delete().in("id", accountIds).eq("workspace_id", GLOBEX_ID);
});

describe("train-predictions job", () => {
  it("stores an active model whose parameters and evaluation parse, and an insufficient_data row with no numbers", async () => {
    const stats = await runTrainPredictions(jobContext(), { accountIds: [richAccountId, poorAccountId], now: () => now });

    expect(stats).toMatchObject({ accountsSeen: 2, accountsFailed: 0, modelsPromoted: 1, modelsInsufficient: 1 });

    const [rich] = await models(richAccountId);
    expect(rich).toMatchObject({ workspace_id: GLOBEX_ID, version: 1, status: "active", training_sample_size: 60 });
    const evaluation = modelEvaluationSchema.safeParse(rich?.evaluation);
    expect(evaluation.success).toBe(true);
    expect(baselineParametersSchema.safeParse(rich?.parameters).success).toBe(true);
    // Postgres returns the inclusive range it was given as a half-open one.
    expect(rich?.training_range).toMatch(/^\[\d{4}-\d{2}-\d{2},\d{4}-\d{2}-\d{2}\)$/);

    const [poor] = await models(poorAccountId);
    expect(poor).toMatchObject({
      version: 1,
      status: "insufficient_data",
      training_sample_size: 5,
      parameters: {},
      evaluation: {},
    });
  });

  it("is idempotent: a second run on the same posts stores no new version", async () => {
    const stats = await runTrainPredictions(jobContext(), { accountIds: [richAccountId, poorAccountId], now: () => now });

    expect(stats).toMatchObject({ modelsUnchanged: 1, modelsInsufficient: 1, modelsPromoted: 0, accountsFailed: 0 });
    expect(await models(richAccountId)).toHaveLength(1);
    expect(await models(poorAccountId)).toHaveLength(1);
  });

  it("fills the real 7-day result of a stored estimate", async () => {
    const [model] = await models(richAccountId);
    const parameters = baselineParametersSchema.parse(model?.parameters);
    const evaluation = modelEvaluationSchema.parse(model?.evaluation);
    // The newest synthetic post: published 8 to 12 days ago, so its seventh day has passed
    // and it is still inside the 30 days the job waits for a real result.
    const variantId = richVariantIds[richVariantIds.length - 1] ?? "";

    const resultId = await storePredictionResult(
      {
        workspaceId: GLOBEX_ID,
        socialAccountId: richAccountId,
        modelId: model?.id ?? "",
        postId: null,
        postVariantId: variantId,
        prediction: predictPost({ parameters, evaluation }, featuresFor({ platform: "linkedin", media_type: "none" })),
      },
      admin,
    );
    expect(resultId).not.toBeNull();

    // A run for another account does not touch this account's estimate.
    const other = await runTrainPredictions(jobContext(), { accountIds: [poorAccountId], now: () => now });
    expect(other.actualsFilled).toBe(0);

    const scoped = await runTrainPredictions(jobContext(), { accountIds: [richAccountId], now: () => now });
    expect(scoped).toMatchObject({ actualsFilled: 1, modelsUnchanged: 1 });

    const stored = await admin.from("prediction_results").select("actual, evaluated_at").eq("id", resultId ?? "").single();
    expect(stored.data?.evaluated_at).not.toBeNull();
    expect(stored.data?.actual).toMatchObject({ measured_after_days: 7 });
    expect(typeof (stored.data?.actual as { impressions?: unknown }).impressions).toBe("number");
  });
});

describe("prediction queries (member session, Row Level Security)", () => {
  it("reads the model quality from the stored evaluation", async () => {
    const [model] = await models(richAccountId);
    const evaluation = modelEvaluationSchema.parse(model?.evaluation);

    const quality = await getModelQuality("globex", richAccountId);

    expect(quality).toMatchObject({
      status: "ready",
      trainingSampleSize: 60,
      testSize: evaluation.test_size,
      mae: evaluation.mae,
      baselineMae: evaluation.baseline_mae,
      intervalCoverage: evaluation.interval_coverage,
      showsReliableEffect: evaluation.beats_baseline,
    });
    if (quality.status === "ready") expect(quality.trainingRange).not.toBeNull();

    const active = await getActiveModels("globex");
    expect(active.some((item) => item.socialAccountId === richAccountId)).toBe(true);
    expect(active.some((item) => item.socialAccountId === poorAccountId)).toBe(false);
  });

  it("says not enough data, with the two post counts only, for the small account", async () => {
    const quality = await getModelQuality("globex", poorAccountId);

    expect(quality).toMatchObject({ status: "insufficient_data", required: 30, available: 5 });
    expect(await getBestTimes("globex", poorAccountId)).toBeNull();
  });

  it("returns the best-time grid and the stored estimate with its real result", async () => {
    const best = await getBestTimes("globex", richAccountId);
    expect(best?.values).toHaveLength(7);
    expect(best?.timeZone).toBe("UTC");

    const recent = await listRecentPredictions("globex", richAccountId);
    expect(recent.predictions).toHaveLength(1);
    expect(recent.predictions[0]?.actual).not.toBeNull();
    expect(recent.liveError.evaluated).toBe(1);
  });
});

"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";

import type { PlatformId } from "@/config/platforms";
import { fetchPublishTargets } from "@/features/posts/queries";
import {
  internalFailure,
  rpcErrorToResult,
  validationFailure,
  workspaceSlugOf,
  type ActionFailure,
  type RpcReasonMessage,
} from "@/features/workspaces/action-helpers";
import {
  generateCampaign,
  generateCaptions,
  generateIdeas,
  repurposeContent,
  rewriteContent,
  suggestHashtags,
} from "@/lib/ai/features";
import { logActivity } from "@/lib/audit/log";
import { routes } from "@/lib/constants/routes";
import { can } from "@/lib/dal/permissions";
import { authorizeAction, type WorkspaceContext } from "@/lib/dal/workspace";
import { logger } from "@/lib/logger";
import { rateLimit } from "@/lib/security/rate-limit";
import { fail, ok, type ActionResult } from "@/lib/utils/result";

import { runAi } from "./run-ai";
import {
  createCampaignDraftsSchema,
  createDraftFromAiSchema,
  generateCampaignSchema,
  generateCaptionsSchema,
  generateIdeasSchema,
  repurposeContentSchema,
  rewriteContentSchema,
  suggestHashtagsSchema,
} from "./schemas";
import type {
  AiUsageDto,
  CampaignPlanDto,
  CaptionsResultDto,
  GenerationMeta,
  HashtagsResultDto,
  IdeasResultDto,
  RepurposeResultDto,
  RewriteResultDto,
} from "./types";

/*
 * Every action is a public endpoint. The six generating actions go through `runAi`:
 * session -> membership -> `ai.use` -> Zod -> rate limit -> availability -> credits ->
 * provider -> `ai_generations` log. They return text and store nothing else: no post is
 * created, scheduled or published by a generation.
 *
 * The two writing actions (`createDraftFromAiAction`, `createCampaignDraftsAction`) run only
 * when a person asks for it, create DRAFT posts through `create_post_with_variants`, and
 * schedule nothing.
 */

type AnySuccess = { generationId: string | null; synthetic: boolean; usage: AiUsageDto; result: { dropped: number } };

function metaOf(run: AnySuccess): GenerationMeta {
  return { generationId: run.generationId, synthetic: run.synthetic, usage: run.usage, dropped: run.result.dropped };
}

export async function generateCaptionsAction(input: unknown): Promise<ActionResult<CaptionsResultDto>> {
  const run = await runAi({
    kind: "caption",
    input,
    schema: generateCaptionsSchema,
    run: ({ parsed }, options) =>
      generateCaptions(
        {
          topic: parsed.topic,
          tone: parsed.tone,
          platform: parsed.platform,
          length: parsed.length,
          brandNotes: parsed.brandNotes,
          count: parsed.count,
        },
        options,
      ),
  });
  if (!run.ok) return run;
  return ok({ ...metaOf(run), captions: run.result.data.captions });
}

export async function suggestHashtagsAction(input: unknown): Promise<ActionResult<HashtagsResultDto>> {
  const run = await runAi({
    kind: "hashtags",
    input,
    schema: suggestHashtagsSchema,
    run: ({ parsed }, options) =>
      suggestHashtags({ text: parsed.text, platform: parsed.platform, count: parsed.count }, options),
  });
  if (!run.ok) return run;
  return ok({ ...metaOf(run), hashtags: run.result.data.hashtags.map(({ tag, reason }) => ({ tag, reason })) });
}

export async function rewriteContentAction(input: unknown): Promise<ActionResult<RewriteResultDto>> {
  const run = await runAi({
    kind: "rewrite",
    input,
    schema: rewriteContentSchema,
    run: ({ parsed }, options) =>
      rewriteContent({ text: parsed.text, mode: parsed.mode, platform: parsed.platform }, options),
  });
  if (!run.ok) return run;
  return ok({ ...metaOf(run), text: run.result.data.text });
}

export async function repurposeContentAction(input: unknown): Promise<ActionResult<RepurposeResultDto>> {
  const run = await runAi({
    kind: "repurpose",
    input,
    schema: repurposeContentSchema,
    run: ({ parsed }, options) =>
      repurposeContent({ text: parsed.text, targetPlatforms: parsed.targetPlatforms }, options),
  });
  if (!run.ok) return run;
  return ok({
    ...metaOf(run),
    variants: run.result.data.variants.map(({ platform, text }) => ({ platform, text })),
    rejectedPlatforms: run.result.data.rejected.map((item) => item.platform),
  });
}

const TOP_POSTS_WINDOW_DAYS = 90;
const TOP_POSTS_COUNT = 5;
const DAY_MS = 86_400_000;

const topPostsSchema = z.object({
  posts: z.array(z.object({ text: z.string().nullable() })),
});

/**
 * Texts of the workspace's own best posts of the last 90 days, read with the caller's
 * session. Only the texts are passed on as background; no metric reaches the model.
 * Returns an empty list when nothing was measured or the read fails: ideas still work.
 */
async function readTopPostTexts(ctx: WorkspaceContext): Promise<{ text: string }[]> {
  const today = new Date();
  const { data, error } = await ctx.supabase.rpc("analytics_top_posts", {
    p_workspace_id: ctx.workspace.id,
    p_from: new Date(today.getTime() - TOP_POSTS_WINDOW_DAYS * DAY_MS).toISOString().slice(0, 10),
    p_to: today.toISOString().slice(0, 10),
    p_limit: TOP_POSTS_COUNT,
  });
  if (error) {
    logger.warn("ai.top_posts_read_failed", { workspaceId: ctx.workspace.id, code: error.code });
    return [];
  }
  const parsed = topPostsSchema.safeParse(data);
  if (!parsed.success) return [];
  return parsed.data.posts.flatMap((post) => (post.text && post.text.trim() !== "" ? [{ text: post.text }] : []));
}

export async function generateIdeasAction(input: unknown): Promise<ActionResult<IdeasResultDto>> {
  const run = await runAi({
    kind: "ideas",
    input,
    schema: generateIdeasSchema,
    prepare: async (parsed, ctx) => ({
      ok: true,
      // Reading post texts needs the analytics permission; without it the ideas use the topic only.
      prepared: parsed.useTopPosts && can(ctx.role, "analytics.read") ? await readTopPostTexts(ctx) : [],
    }),
    run: ({ parsed, prepared }, options) =>
      generateIdeas(
        {
          topic: parsed.topic,
          audience: parsed.audience,
          count: parsed.count,
          topPosts: prepared.length > 0 ? prepared : undefined,
        },
        options,
      ),
  });
  if (!run.ok) return run;
  return ok({
    ...metaOf(run),
    ideas: run.result.data.ideas.map(({ title, angle, format }) => ({ title, angle, format })),
  });
}

const ACCOUNT_UNKNOWN =
  "One of the selected accounts is not connected to this workspace any more. Remove it and try again.";

/** The platforms of the selected accounts, read under Row Level Security. */
async function platformsOf(
  ctx: WorkspaceContext,
  accountIds: readonly string[],
): Promise<{ ok: true; platforms: PlatformId[] } | ActionFailure<never>> {
  let accounts;
  try {
    accounts = await fetchPublishTargets(ctx, { accountIds });
  } catch {
    return fail("INTERNAL", "Something went wrong on our side. Try again in a moment.") as ActionFailure<never>;
  }
  if (accounts.length !== accountIds.length) {
    return fail("VALIDATION", ACCOUNT_UNKNOWN, { fieldErrors: { accountIds: [ACCOUNT_UNKNOWN] } }) as ActionFailure<never>;
  }
  return { ok: true, platforms: [...new Set(accounts.map((account) => account.platform))] };
}

/**
 * Step 1 of a campaign: a dated series of draft texts. Creates NO post. The user reviews the
 * plan and confirms with `createCampaignDraftsAction`.
 */
export async function generateCampaignAction(input: unknown): Promise<ActionResult<CampaignPlanDto>> {
  const run = await runAi({
    kind: "campaign",
    input,
    schema: generateCampaignSchema,
    // Writing drafts is the purpose of a campaign, so the role must be able to create posts.
    permissions: ["posts.create"],
    prepare: async (parsed, ctx) => {
      const accounts = await platformsOf(ctx, parsed.accountIds);
      if (!accounts.ok) return accounts;
      return { ok: true, prepared: accounts.platforms };
    },
    run: ({ parsed, prepared }, options) =>
      generateCampaign(
        {
          goal: parsed.goal,
          startDate: parsed.startDate,
          endDate: parsed.endDate,
          postsPerWeek: parsed.postsPerWeek,
          platforms: prepared,
          brandNotes: parsed.brandNotes,
        },
        options,
      ),
  });
  if (!run.ok) return run;
  return ok({
    ...metaOf(run),
    drafts: run.result.data.drafts.map(({ date, theme, text }) => ({ date, theme, text })),
    accountIds: run.parsed.accountIds,
  });
}

// ---------------------------------------------------------------------------
// Draft posts (only when a person asks for them)
// ---------------------------------------------------------------------------

const DRAFT_REASONS: Record<string, RpcReasonMessage> = {
  role_not_allowed: "Your role does not allow creating posts.",
  variant_account_unknown: ACCOUNT_UNKNOWN,
  ai_generation_unknown: "The AI result this draft was started from is not available any more.",
};

const POST_TITLE_MAX = 200;
const CAMPAIGN_LABEL_MAX = 100;

async function authorizeDraftWrite<T>(
  input: unknown,
): Promise<{ ok: true; ctx: WorkspaceContext } | ActionFailure<T>> {
  const auth = await authorizeAction<T>(workspaceSlugOf(input), "posts.create");
  if (!auth.ok) return auth;
  // The text comes from an AI tool, so the role must also hold `ai.use`.
  if (!can(auth.ctx.role, "ai.use")) {
    return fail<T>("FORBIDDEN", "Your role does not allow this action.") as ActionFailure<T>;
  }
  return auth;
}

async function checkWriteRate<T>(ctx: WorkspaceContext): Promise<ActionFailure<T> | null> {
  const limit = await rateLimit("postWrite", ctx.user.id);
  if (limit.allowed) return null;
  return fail<T>("RATE_LIMITED", "You are making changes too quickly. Wait a moment and try again.", {
    retryAfterSeconds: limit.retryAfterSeconds,
  }) as ActionFailure<T>;
}

/** Only a generation of this workspace may be referenced. Read under Row Level Security. */
async function generationExists(ctx: WorkspaceContext, generationId: string, kind?: string): Promise<boolean> {
  let query = ctx.supabase
    .from("ai_generations")
    .select("id")
    .eq("workspace_id", ctx.workspace.id)
    .eq("id", generationId)
    .eq("status", "succeeded");
  if (kind) query = query.eq("kind", kind);
  const { data, error } = await query.maybeSingle();
  return !error && data !== null;
}

/**
 * "Use in composer": stores one generated text as a DRAFT post and returns its id; the
 * browser then opens the composer on that draft, where the text is ordinary editable text.
 * Nothing is scheduled or published.
 */
export async function createDraftFromAiAction(input: unknown): Promise<ActionResult<{ postId: string }>> {
  const auth = await authorizeDraftWrite<{ postId: string }>(input);
  if (!auth.ok) return auth;
  const { ctx } = auth;

  const parsed = createDraftFromAiSchema.safeParse(input);
  if (!parsed.success) return validationFailure(parsed.error);
  const { text, generationId } = parsed.data;

  const limited = await checkWriteRate<{ postId: string }>(ctx);
  if (limited) return limited;

  const linked = generationId && (await generationExists(ctx, generationId)) ? generationId : null;

  const { data: postId, error } = await ctx.supabase.rpc("create_post_with_variants", {
    p_workspace_id: ctx.workspace.id,
    p_payload: { content: text, source: "ai", ai_generation_id: linked, variants: [], media: [] },
  });
  if (error) return rpcErrorToResult(error, DRAFT_REASONS);
  if (typeof postId !== "string" || postId.length === 0) {
    return internalFailure("create_post_with_variants returned no id", {});
  }

  await logActivity(ctx, "post.created", { type: "post", id: postId }, { accounts: 0, media: 0, source: "ai" });
  revalidatePath(routes.workspace(ctx.workspace.slug).posts());
  return ok({ postId });
}

/**
 * Step 2 of a campaign: the user confirmed the plan. Creates one DRAFT post per confirmed
 * item, addressed to the selected accounts. The proposed date is kept in the title only;
 * nothing is scheduled.
 */
export async function createCampaignDraftsAction(
  input: unknown,
): Promise<ActionResult<{ generationId: string; drafts: { postId: string }[] }>> {
  type Data = { generationId: string; drafts: { postId: string }[] };
  const auth = await authorizeDraftWrite<Data>(input);
  if (!auth.ok) return auth;
  const { ctx } = auth;

  const parsed = createCampaignDraftsSchema.safeParse(input);
  if (!parsed.success) return validationFailure(parsed.error);
  const { generationId, accountIds, drafts } = parsed.data;

  const limited = await checkWriteRate<Data>(ctx);
  if (limited) return limited;

  if (!(await generationExists(ctx, generationId, "campaign"))) {
    return fail("NOT_FOUND", "This campaign plan does not exist any more. Generate it again.");
  }
  const accounts = await platformsOf(ctx, accountIds);
  if (!accounts.ok) return accounts;

  const first = drafts[0]?.date ?? "";
  const campaignLabel = `AI campaign ${first}`.slice(0, CAMPAIGN_LABEL_MAX);
  const created: { postId: string }[] = [];
  for (const draft of drafts) {
    const { data: postId, error } = await ctx.supabase.rpc("create_post_with_variants", {
      p_workspace_id: ctx.workspace.id,
      p_payload: {
        title: `${draft.date} · ${draft.theme}`.slice(0, POST_TITLE_MAX),
        content: draft.text,
        campaign_label: campaignLabel,
        source: "ai",
        ai_generation_id: generationId,
        variants: accountIds.map((accountId) => ({ social_account_id: accountId, content: null, platform_options: {} })),
        media: [],
      },
    });
    if (error || typeof postId !== "string" || postId.length === 0) {
      if (created.length > 0) {
        // Some drafts exist already: say so instead of pretending nothing happened.
        await logActivity(ctx, "ai.campaign_drafts_created", { type: "ai_generation", id: generationId }, {
          drafts: created.length,
          requested: drafts.length,
          accounts: accountIds.length,
        });
        revalidatePath(routes.workspace(ctx.workspace.slug).posts());
        return fail(
          "INTERNAL",
          `${created.length} of ${drafts.length} drafts were created, then something went wrong. Open Posts to see them before you try again.`,
        );
      }
      return error ? rpcErrorToResult(error, DRAFT_REASONS) : internalFailure("create_post_with_variants returned no id", {});
    }
    created.push({ postId });
  }

  await logActivity(ctx, "ai.campaign_drafts_created", { type: "ai_generation", id: generationId }, {
    drafts: created.length,
    requested: drafts.length,
    accounts: accountIds.length,
  });
  revalidatePath(routes.workspace(ctx.workspace.slug).posts());
  return ok({ generationId, drafts: created });
}

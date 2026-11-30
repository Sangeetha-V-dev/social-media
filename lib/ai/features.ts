import "server-only";

import type { ZodType } from "zod";

import type { PlatformId } from "@/config/platforms";
import type { Json } from "@/types/database.types";

import { AIError } from "./errors";
import {
  AI_INPUT_LIMITS,
  MAX_OUTPUT_SHORT_TEXT_CHARS,
  MAX_OUTPUT_TEXT_CHARS,
  assertOutputText,
  checkHashtagSuggestions,
  checkOutputText,
  getPlatformTextLimits,
  outputRejectedError,
  type HashtagSuggestion,
  type OutputRejection,
  type PlatformLimitOverrides,
  type PlatformTextLimits,
} from "./guardrails";
import { buildCampaignPrompt } from "./prompts/campaign.v1";
import { buildCaptionPrompt } from "./prompts/caption.v1";
import { buildHashtagsPrompt } from "./prompts/hashtags.v1";
import { buildIdeasPrompt } from "./prompts/ideas.v1";
import { buildReplyPrompt } from "./prompts/reply.v1";
import { buildRepurposePrompt } from "./prompts/repurpose.v1";
import { buildRewritePrompt } from "./prompts/rewrite.v1";
import { buildSentimentPrompt } from "./prompts/sentiment.v1";
import { getAIProvider } from "./registry";
import {
  campaignInputSchema,
  campaignOutputSchema,
  captionInputSchema,
  captionOutputSchema,
  hashtagsInputSchema,
  hashtagsOutputSchema,
  ideasInputSchema,
  ideasOutputSchema,
  replyInputSchema,
  replyOutputSchema,
  repurposeInputSchema,
  repurposeOutputSchema,
  rewriteInputSchema,
  rewriteOutputSchema,
  sentimentBatchInputSchema,
  sentimentOutputSchema,
  slotKey,
  type CampaignInput,
  type CaptionInput,
  type HashtagsInput,
  type IdeaFormat,
  type IdeasInput,
  type ReplyInput,
  type RepurposeInput,
  type RewriteInput,
  type Sentiment,
  type SentimentBatchInput,
} from "./schemas";
import {
  AI_CREDIT_COSTS,
  type AIFinishReason,
  type AIGenerationKind,
  type AIProvider,
  type AIUsage,
  type BuiltPrompt,
} from "./types";

/**
 * One function per AI feature: validate input -> build the versioned prompt -> call the
 * provider -> validate against the output schema -> apply guardrails -> typed result.
 *
 * These functions do NOT check the session, permissions, plan credits or rate limits and
 * do not write to the database. The Server Action wrapper does that, in this order:
 * session -> membership -> `requirePermission('ai.use')` -> rate limit -> `tryConsumeCredits`
 * -> feature function -> `recordGeneration` (-> `refundCredits` when the call failed).
 *
 * Every text in a result is untrusted plain text: render it as text, never as HTML.
 * Nothing here publishes, schedules or sends anything.
 *
 * Failures throw `AIError`. When the provider was reached, `error.context` says which
 * prompt version and model were used, so the failed call can still be logged.
 */

export type AIFeatureOptions = {
  /** Default: `getAIProvider()`. Tests pass the fake provider. */
  readonly provider?: AIProvider;
  /**
   * Text and hashtag limits per platform, normally from the platform adapters' capability
   * matrix. Without an entry, the documented limit applies, or the library's short
   * fallback cap when none is documented (see `guardrails.ts`).
   */
  readonly platformLimits?: PlatformLimitOverrides;
};

export type AIFeatureResult<K extends AIGenerationKind, T> = {
  readonly kind: K;
  readonly data: T;
  readonly provider: string;
  readonly model: string;
  readonly promptVersion: string;
  readonly usage: AIUsage;
  readonly latencyMs: number;
  readonly finishReason: AIFinishReason;
  /** The provider's request ID of the last call, when it sent one. */
  readonly requestId: string | null;
  /** True when the first model output was malformed and a repair request fixed it. */
  readonly repaired: boolean;
  /** Items the guardrails removed (too long, HTML, invalid hashtag, ...). */
  readonly dropped: number;
  /** The platform limits that were applied, with where each one came from. */
  readonly limits: readonly PlatformTextLimits[];
  /** Credits this kind of generation costs (`AI_CREDIT_COSTS`). */
  readonly credits: number;
  /** JSON-safe request and result, ready for `recordGeneration`. */
  readonly log: { readonly input: Json; readonly output: Json };
};

type FeaturePlan<O, T> = {
  readonly prompt: BuiltPrompt;
  readonly outputSchema: ZodType<O>;
  readonly limits: readonly PlatformTextLimits[];
  /** What is stored as `ai_generations.input`. */
  readonly logInput: unknown;
  /** Applies the guardrails. Throws `AIError('output_rejected')` when nothing usable is left. */
  readonly finalize: (object: O) => { readonly data: T; readonly dropped: number };
};

function toJson(value: unknown): Json {
  return JSON.parse(JSON.stringify(value ?? null)) as Json;
}

function parseInput<I>(schema: ZodType<I>, raw: unknown): I {
  const parsed = schema.safeParse(raw);
  if (parsed.success) return parsed.data;
  // Field paths only: the rejected values are user content.
  const fields = [...new Set(parsed.error.issues.map((issue) => issue.path.map(String).join(".") || "(input)"))];
  throw new AIError("input_rejected", `The AI request input is invalid: ${fields.slice(0, 8).join(", ")}.`);
}

async function runFeature<K extends AIGenerationKind, O, T>(
  kind: K,
  options: AIFeatureOptions | undefined,
  plan: FeaturePlan<O, T>,
): Promise<AIFeatureResult<K, T>> {
  const provider = options?.provider ?? getAIProvider();
  const { prompt } = plan;
  try {
    const result = await provider.generateObject({
      system: prompt.system,
      prompt: prompt.prompt,
      schema: plan.outputSchema,
      maxOutputTokens: prompt.maxOutputTokens,
      tier: prompt.tier,
    });
    if (result.finishReason === "length") {
      throw new AIError("truncated", "The AI output was cut off before it was complete.", {
        usage: result.usage,
        requestId: result.requestId,
      });
    }
    let finalized: { readonly data: T; readonly dropped: number };
    try {
      finalized = plan.finalize(result.object);
    } catch (error) {
      // The tokens were spent even though the output was refused.
      if (error instanceof AIError && error.usage === undefined) {
        throw new AIError(error.code, error.message, { usage: result.usage, requestId: result.requestId });
      }
      throw error;
    }
    return {
      kind,
      data: finalized.data,
      provider: result.provider,
      model: result.model,
      promptVersion: prompt.version,
      usage: result.usage,
      latencyMs: result.latencyMs,
      finishReason: result.finishReason,
      requestId: result.requestId,
      repaired: result.repaired,
      dropped: finalized.dropped,
      limits: plan.limits,
      credits: AI_CREDIT_COSTS[kind],
      log: { input: toJson(plan.logInput), output: toJson(finalized.data) },
    };
  } catch (error) {
    if (error instanceof AIError && error.context === undefined) {
      error.context = {
        kind,
        promptVersion: prompt.version,
        provider: provider.name,
        model: provider.modelFor(prompt.tier),
      };
    }
    throw error;
  }
}

function rulesFor(limits: PlatformTextLimits): { maxLength: number; maxHashtags: number | null } {
  return { maxLength: limits.maxTextLength, maxHashtags: limits.maxHashtags };
}

/** Keeps the texts that pass; reports the first reason when none does. */
function keepValidTexts(
  texts: readonly string[],
  rules: { maxLength: number; maxHashtags?: number | null },
): { kept: string[]; firstRejection: OutputRejection | undefined } {
  const kept: string[] = [];
  let firstRejection: OutputRejection | undefined;
  for (const raw of texts) {
    const check = checkOutputText(raw, rules);
    if (check.ok) {
      if (!kept.includes(check.text)) kept.push(check.text);
    } else {
      firstRejection ??= check.reason;
    }
  }
  return { kept, firstRejection };
}

// ---------------------------------------------------------------------------
// Captions
// ---------------------------------------------------------------------------

export type CaptionsData = { readonly captions: string[] };

/** Up to `count` caption variants, each within the platform's text and hashtag limits. */
export async function generateCaptions(
  input: CaptionInput,
  options?: AIFeatureOptions,
): Promise<AIFeatureResult<"caption", CaptionsData>> {
  const parsed = parseInput(captionInputSchema, input);
  const limits = getPlatformTextLimits(parsed.platform, options?.platformLimits);
  return runFeature("caption", options, {
    prompt: buildCaptionPrompt(parsed, limits),
    outputSchema: captionOutputSchema(parsed.count),
    limits: [limits],
    logInput: parsed,
    finalize: (object) => {
      const { kept, firstRejection } = keepValidTexts(object.captions.slice(0, parsed.count), rulesFor(limits));
      if (kept.length === 0) throw outputRejectedError(firstRejection ?? "empty");
      return { data: { captions: kept }, dropped: object.captions.length - kept.length };
    },
  });
}

// ---------------------------------------------------------------------------
// Hashtags
// ---------------------------------------------------------------------------

export type HashtagsData = { readonly hashtags: HashtagSuggestion[] };

/**
 * Hashtag suggestions with a content-based reason each. The count never exceeds the
 * platform's hashtag limit. Reasons that claim reach or popularity are dropped.
 */
export async function suggestHashtags(
  input: HashtagsInput,
  options?: AIFeatureOptions,
): Promise<AIFeatureResult<"hashtags", HashtagsData>> {
  const parsed = parseInput(hashtagsInputSchema, input);
  const limits = getPlatformTextLimits(parsed.platform, options?.platformLimits);
  const count = Math.max(1, Math.min(parsed.count, limits.maxHashtags ?? AI_INPUT_LIMITS.hashtagCount));
  return runFeature("hashtags", options, {
    prompt: buildHashtagsPrompt(parsed, count),
    outputSchema: hashtagsOutputSchema(count),
    limits: [limits],
    logInput: parsed,
    finalize: (object) => {
      const checked = checkHashtagSuggestions(object.hashtags, count);
      if (checked.hashtags.length === 0) throw outputRejectedError("empty");
      return { data: { hashtags: checked.hashtags }, dropped: checked.dropped };
    },
  });
}

// ---------------------------------------------------------------------------
// Rewrite
// ---------------------------------------------------------------------------

export type RewriteData = { readonly text: string };

export async function rewriteContent(
  input: RewriteInput,
  options?: AIFeatureOptions,
): Promise<AIFeatureResult<"rewrite", RewriteData>> {
  const parsed = parseInput(rewriteInputSchema, input);
  const limits =
    parsed.platform === undefined ? undefined : getPlatformTextLimits(parsed.platform, options?.platformLimits);
  const maxLength = limits?.maxTextLength ?? MAX_OUTPUT_TEXT_CHARS;
  return runFeature("rewrite", options, {
    prompt: buildRewritePrompt(parsed, maxLength, limits),
    outputSchema: rewriteOutputSchema,
    limits: limits === undefined ? [] : [limits],
    logInput: parsed,
    finalize: (object) => ({
      data: { text: assertOutputText(object.text, { maxLength, maxHashtags: limits?.maxHashtags }) },
      dropped: 0,
    }),
  });
}

// ---------------------------------------------------------------------------
// Repurpose
// ---------------------------------------------------------------------------

export type RepurposeData = {
  readonly variants: { readonly platform: PlatformId; readonly text: string }[];
  /** Target platforms whose variant failed a guardrail and was left out. */
  readonly rejected: { readonly platform: PlatformId; readonly reason: OutputRejection }[];
};

/** One variant per target platform, each within that platform's limits. */
export async function repurposeContent(
  input: RepurposeInput,
  options?: AIFeatureOptions,
): Promise<AIFeatureResult<"repurpose", RepurposeData>> {
  const parsed = parseInput(repurposeInputSchema, input);
  const limits = parsed.targetPlatforms.map((platform) => getPlatformTextLimits(platform, options?.platformLimits));
  return runFeature("repurpose", options, {
    prompt: buildRepurposePrompt(parsed, limits),
    outputSchema: repurposeOutputSchema(parsed.targetPlatforms),
    limits,
    logInput: parsed,
    finalize: (object) => {
      const variants: RepurposeData["variants"] = [];
      const rejected: RepurposeData["rejected"] = [];
      for (const limit of limits) {
        const check = checkOutputText(object.variants[limit.platform] ?? "", rulesFor(limit));
        if (check.ok) variants.push({ platform: limit.platform, text: check.text });
        else rejected.push({ platform: limit.platform, reason: check.reason });
      }
      if (variants.length === 0) throw outputRejectedError(rejected[0]?.reason ?? "empty");
      return { data: { variants, rejected }, dropped: rejected.length };
    },
  });
}

// ---------------------------------------------------------------------------
// Ideas
// ---------------------------------------------------------------------------

export type IdeasData = {
  readonly ideas: { readonly title: string; readonly angle: string; readonly format: IdeaFormat }[];
};

export async function generateIdeas(
  input: IdeasInput,
  options?: AIFeatureOptions,
): Promise<AIFeatureResult<"ideas", IdeasData>> {
  const parsed = parseInput(ideasInputSchema, input);
  return runFeature("ideas", options, {
    prompt: buildIdeasPrompt(parsed),
    outputSchema: ideasOutputSchema(parsed.count),
    limits: [],
    logInput: parsed,
    finalize: (object) => {
      const ideas: IdeasData["ideas"] = [];
      for (const idea of object.ideas.slice(0, parsed.count)) {
        const title = checkOutputText(idea.title, { maxLength: MAX_OUTPUT_SHORT_TEXT_CHARS });
        const angle = checkOutputText(idea.angle, { maxLength: MAX_OUTPUT_SHORT_TEXT_CHARS });
        if (title.ok && angle.ok) ideas.push({ title: title.text, angle: angle.text, format: idea.format });
      }
      if (ideas.length === 0) throw outputRejectedError("empty");
      return { data: { ideas }, dropped: object.ideas.length - ideas.length };
    },
  });
}

// ---------------------------------------------------------------------------
// Campaign (drafts only)
// ---------------------------------------------------------------------------

const DAY_MS = 86_400_000;

/**
 * The posting dates of a campaign, as `YYYY-MM-DD` (UTC calendar days): `postsPerWeek`
 * dates spread evenly over each 7-day block that starts on `startDate`, up to and
 * including `endDate`. Computed here, never by the model.
 */
export function planCampaignDates(startDate: string, endDate: string, postsPerWeek: number): string[] {
  const start = Date.parse(`${startDate}T00:00:00.000Z`);
  const end = Date.parse(`${endDate}T00:00:00.000Z`);
  if (Number.isNaN(start) || Number.isNaN(end) || !Number.isInteger(postsPerWeek) || postsPerWeek < 1) return [];
  const perWeek = Math.min(postsPerWeek, 7);
  const dates: string[] = [];
  for (let week = 0; start + week * 7 * DAY_MS <= end; week += 1) {
    for (let index = 0; index < perWeek; index += 1) {
      const day = start + (week * 7 + Math.floor((index * 7) / perWeek)) * DAY_MS;
      if (day > end) break;
      dates.push(new Date(day).toISOString().slice(0, 10));
    }
  }
  return dates;
}

export type CampaignDraft = {
  /** Proposed posting date. A suggestion: nothing is scheduled. */
  readonly date: string;
  readonly theme: string;
  readonly text: string;
  /** Always `draft`. A person confirms before anything is scheduled. */
  readonly status: "draft";
};

export type CampaignData = {
  readonly drafts: CampaignDraft[];
  readonly platforms: PlatformId[];
};

/**
 * A dated series of DRAFT post texts. Creates nothing in the database and schedules
 * nothing: the caller stores the drafts as `posts` rows with status `draft`.
 */
export async function generateCampaign(
  input: CampaignInput,
  options?: AIFeatureOptions,
): Promise<AIFeatureResult<"campaign", CampaignData>> {
  const parsed = parseInput(campaignInputSchema, input);
  const days = (Date.parse(parsed.endDate) - Date.parse(parsed.startDate)) / DAY_MS + 1;
  if (days > AI_INPUT_LIMITS.campaignDays) {
    throw new AIError("input_rejected", `A campaign can cover at most ${AI_INPUT_LIMITS.campaignDays} days.`);
  }
  const dates = planCampaignDates(parsed.startDate, parsed.endDate, parsed.postsPerWeek);
  if (dates.length > AI_INPUT_LIMITS.campaignPosts) {
    throw new AIError(
      "input_rejected",
      `A campaign can have at most ${AI_INPUT_LIMITS.campaignPosts} posts; this one would have ${dates.length}.`,
    );
  }
  const limits = parsed.platforms.map((platform) => getPlatformTextLimits(platform, options?.platformLimits));
  const maxLength = Math.min(...limits.map((limit) => limit.maxTextLength));
  const hashtagLimits = limits.flatMap((limit) => (limit.maxHashtags === null ? [] : [limit.maxHashtags]));
  const maxHashtags = hashtagLimits.length === 0 ? null : Math.min(...hashtagLimits);

  return runFeature("campaign", options, {
    prompt: buildCampaignPrompt(parsed, dates, maxLength),
    outputSchema: campaignOutputSchema(dates.length),
    limits,
    logInput: parsed,
    finalize: (object) => {
      const drafts: CampaignDraft[] = [];
      let firstRejection: OutputRejection | undefined;
      dates.forEach((date, index) => {
        const post = object.posts[slotKey("p", index + 1)];
        if (post === undefined) return;
        const text = checkOutputText(post.text, { maxLength, maxHashtags });
        const theme = checkOutputText(post.theme, { maxLength: MAX_OUTPUT_SHORT_TEXT_CHARS });
        if (text.ok && theme.ok) drafts.push({ date, theme: theme.text, text: text.text, status: "draft" });
        else if (!text.ok) firstRejection ??= text.reason;
        else if (!theme.ok) firstRejection ??= theme.reason;
      });
      if (drafts.length === 0) throw outputRejectedError(firstRejection ?? "empty");
      return { data: { drafts, platforms: parsed.platforms }, dropped: dates.length - drafts.length };
    },
  });
}

// ---------------------------------------------------------------------------
// Reply draft
// ---------------------------------------------------------------------------

export type ReplyData = {
  readonly text: string;
  /**
   * Always true. The draft goes to `ai_reply_suggestions` as `pending_approval`; only the
   * audited auto-send opt-in of a workflow may skip the review, and that is decided by
   * the automation code, never here.
   */
  readonly requiresApproval: true;
};

/** A draft reply to a comment or direct message. Sends nothing. */
export async function draftReply(
  input: ReplyInput,
  options?: AIFeatureOptions,
): Promise<AIFeatureResult<"reply", ReplyData>> {
  const parsed = parseInput(replyInputSchema, input);
  const limits = getPlatformTextLimits(parsed.platform, options?.platformLimits);
  return runFeature("reply", options, {
    prompt: buildReplyPrompt(parsed, limits),
    outputSchema: replyOutputSchema,
    limits: [limits],
    logInput: parsed,
    finalize: (object) => ({
      data: { text: assertOutputText(object.reply, rulesFor(limits)), requiresApproval: true },
      dropped: 0,
    }),
  });
}

// ---------------------------------------------------------------------------
// Sentiment (batch)
// ---------------------------------------------------------------------------

export type SentimentResult = {
  readonly id: string;
  readonly sentiment: Sentiment;
  /** Polarity from -1 to 1, three decimals: fits `comments.sentiment_score`. */
  readonly score: number;
};

export type SentimentBatchData = {
  readonly results: SentimentResult[];
  /** Comments without text (for example media only). They were not sent to the provider. */
  readonly skippedIds: string[];
};

/**
 * Classifies up to 25 comments in one call. Comment IDs stay in this process: the prompt
 * labels comments `c1`, `c2`, ... A comment missing from `results` has no sentiment;
 * store it as missing, not as neutral.
 */
export async function classifySentimentBatch(
  input: SentimentBatchInput,
  options?: AIFeatureOptions,
): Promise<AIFeatureResult<"sentiment", SentimentBatchData>> {
  const parsed = parseInput(sentimentBatchInputSchema, input);
  const withText = parsed.comments.filter((comment) => comment.text !== "");
  const skippedIds = parsed.comments.filter((comment) => comment.text === "").map((comment) => comment.id);
  if (withText.length === 0) {
    throw new AIError("input_rejected", "None of the comments has text to classify.");
  }
  return runFeature("sentiment", options, {
    prompt: buildSentimentPrompt(withText.map((comment) => comment.text)),
    outputSchema: sentimentOutputSchema(withText.length),
    limits: [],
    // The comment texts are already stored on `comments`; the log keeps only their IDs.
    logInput: { commentIds: withText.map((comment) => comment.id), skippedIds },
    finalize: (object) => {
      const results: SentimentResult[] = [];
      withText.forEach((comment, index) => {
        const result = object.results[slotKey("c", index + 1)];
        if (result === undefined) return;
        results.push({
          id: comment.id,
          sentiment: result.sentiment,
          score: Math.round(Math.max(-1, Math.min(1, result.score)) * 1000) / 1000,
        });
      });
      if (results.length === 0) throw outputRejectedError("empty");
      return { data: { results, skippedIds }, dropped: withText.length - results.length };
    },
  });
}

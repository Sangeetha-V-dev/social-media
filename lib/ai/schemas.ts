import "server-only";

import { z } from "zod";

import { PLATFORM_IDS, type PlatformId } from "@/config/platforms";

import {
  AI_INPUT_LIMITS,
  MAX_OUTPUT_SHORT_TEXT_CHARS,
  MAX_OUTPUT_TEXT_CHARS,
  cleanInputText,
  truncateForClassification,
} from "./guardrails";

/**
 * Zod schemas of the AI features.
 *
 * - Input schemas: what a feature function accepts. Server Actions can reuse them for form
 *   validation; the feature functions parse with them again.
 * - Output schemas: what the model must return. They are built per request (number of
 *   items, platform keys) so the structure itself enforces "one variant per platform" and
 *   "one result per comment". Unknown keys in model output are dropped by `z.object`.
 */

// ---------------------------------------------------------------------------
// Shared pieces
// ---------------------------------------------------------------------------

const platformSchema = z.enum(PLATFORM_IDS);

/** Cleans control characters, trims, then requires 1..max characters. Never truncates. */
function inputText(maxChars: number) {
  return z.string().transform(cleanInputText).pipe(z.string().min(1).max(maxChars));
}

function optionalInputText(maxChars: number) {
  return z
    .string()
    .transform(cleanInputText)
    .pipe(z.string().max(maxChars))
    .optional()
    .transform((value) => (value === undefined || value === "" ? undefined : value));
}

/** Shortened instead of rejected: only used for background text and classification. */
function backgroundText(maxChars: number) {
  return z.string().transform((value) => truncateForClassification(value, maxChars));
}

const outputText = z.string().min(1).max(MAX_OUTPUT_TEXT_CHARS);
const outputShortText = z.string().min(1).max(MAX_OUTPUT_SHORT_TEXT_CHARS);

export const AI_TONES = [
  "friendly",
  "professional",
  "playful",
  "bold",
  "informative",
  "inspirational",
] as const;
export type AITone = (typeof AI_TONES)[number];

export const CAPTION_LENGTHS = ["short", "medium", "long"] as const;
export type CaptionLength = (typeof CAPTION_LENGTHS)[number];

export const REWRITE_MODES = ["shorter", "longer", "more_formal", "friendlier", "fix_grammar"] as const;
export type RewriteMode = (typeof REWRITE_MODES)[number];

export const IDEA_FORMATS = ["text", "image", "carousel", "video", "story", "poll"] as const;
export type IdeaFormat = (typeof IDEA_FORMATS)[number];

export const SENTIMENTS = ["positive", "neutral", "negative"] as const;
export type Sentiment = (typeof SENTIMENTS)[number];

export const REPLY_TARGET_TYPES = ["comment", "message"] as const;
export type ReplyTargetType = (typeof REPLY_TARGET_TYPES)[number];

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/** A real calendar date as `YYYY-MM-DD`. */
const isoDateSchema = z
  .string()
  .regex(ISO_DATE)
  .refine((value) => {
    const date = new Date(`${value}T00:00:00.000Z`);
    return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
  });

// ---------------------------------------------------------------------------
// Input schemas
// ---------------------------------------------------------------------------

export const captionInputSchema = z.object({
  topic: inputText(AI_INPUT_LIMITS.topicChars),
  tone: z.enum(AI_TONES),
  platform: platformSchema,
  length: z.enum(CAPTION_LENGTHS).default("medium"),
  brandNotes: optionalInputText(AI_INPUT_LIMITS.brandNotesChars),
  count: z.number().int().min(1).max(AI_INPUT_LIMITS.captionCount).default(3),
});
export type CaptionInput = z.input<typeof captionInputSchema>;
export type ParsedCaptionInput = z.output<typeof captionInputSchema>;

export const hashtagsInputSchema = z.object({
  text: inputText(AI_INPUT_LIMITS.sourceTextChars),
  platform: platformSchema,
  count: z.number().int().min(1).max(AI_INPUT_LIMITS.hashtagCount).default(10),
});
export type HashtagsInput = z.input<typeof hashtagsInputSchema>;
export type ParsedHashtagsInput = z.output<typeof hashtagsInputSchema>;

export const rewriteInputSchema = z.object({
  text: inputText(AI_INPUT_LIMITS.sourceTextChars),
  mode: z.enum(REWRITE_MODES),
  platform: platformSchema.optional(),
});
export type RewriteInput = z.input<typeof rewriteInputSchema>;
export type ParsedRewriteInput = z.output<typeof rewriteInputSchema>;

export const repurposeInputSchema = z.object({
  text: inputText(AI_INPUT_LIMITS.sourceTextChars),
  targetPlatforms: z
    .array(platformSchema)
    .min(1)
    .max(AI_INPUT_LIMITS.targetPlatforms)
    .refine((platforms) => new Set(platforms).size === platforms.length),
});
export type RepurposeInput = z.input<typeof repurposeInputSchema>;
export type ParsedRepurposeInput = z.output<typeof repurposeInputSchema>;

export const ideasInputSchema = z.object({
  topic: inputText(AI_INPUT_LIMITS.topicChars),
  audience: optionalInputText(AI_INPUT_LIMITS.audienceChars),
  count: z.number().int().min(1).max(AI_INPUT_LIMITS.ideaCount).default(5),
  /** Texts of the workspace's own past posts, as background. No metrics are passed. */
  topPosts: z
    .array(z.object({ text: backgroundText(AI_INPUT_LIMITS.contextPostChars) }))
    .max(AI_INPUT_LIMITS.topPosts)
    .optional(),
});
export type IdeasInput = z.input<typeof ideasInputSchema>;
export type ParsedIdeasInput = z.output<typeof ideasInputSchema>;

export const campaignInputSchema = z
  .object({
    goal: inputText(AI_INPUT_LIMITS.goalChars),
    startDate: isoDateSchema,
    endDate: isoDateSchema,
    postsPerWeek: z.number().int().min(1).max(7),
    platforms: z
      .array(platformSchema)
      .min(1)
      .max(AI_INPUT_LIMITS.targetPlatforms)
      .refine((platforms) => new Set(platforms).size === platforms.length),
    brandNotes: optionalInputText(AI_INPUT_LIMITS.brandNotesChars),
  })
  .refine((value) => value.endDate >= value.startDate, { path: ["endDate"] });
export type CampaignInput = z.input<typeof campaignInputSchema>;
export type ParsedCampaignInput = z.output<typeof campaignInputSchema>;

export const replyInputSchema = z.object({
  targetType: z.enum(REPLY_TARGET_TYPES),
  platform: platformSchema,
  /** The comment or message to answer. Untrusted platform data. */
  incomingText: inputText(AI_INPUT_LIMITS.incomingTextChars),
  authorName: optionalInputText(AI_INPUT_LIMITS.authorNameChars),
  /** The workspace's own post the comment was left on, as background. */
  postText: backgroundText(AI_INPUT_LIMITS.contextPostChars).optional(),
  tone: z.enum(AI_TONES).default("friendly"),
  brandNotes: optionalInputText(AI_INPUT_LIMITS.brandNotesChars),
});
export type ReplyInput = z.input<typeof replyInputSchema>;
export type ParsedReplyInput = z.output<typeof replyInputSchema>;

export const sentimentBatchInputSchema = z.object({
  comments: z
    .array(
      z.object({
        id: z.string().min(1).max(AI_INPUT_LIMITS.sentimentIdChars),
        text: backgroundText(AI_INPUT_LIMITS.sentimentCommentChars),
      }),
    )
    .min(1)
    .max(AI_INPUT_LIMITS.sentimentBatchSize)
    .refine((comments) => new Set(comments.map((comment) => comment.id)).size === comments.length),
});
export type SentimentBatchInput = z.input<typeof sentimentBatchInputSchema>;
export type ParsedSentimentBatchInput = z.output<typeof sentimentBatchInputSchema>;

// ---------------------------------------------------------------------------
// Output schemas (what the model returns)
// ---------------------------------------------------------------------------

export function captionOutputSchema(count: number) {
  return z.object({ captions: z.array(outputText).min(1).max(count) });
}

export function hashtagsOutputSchema(count: number) {
  return z.object({
    hashtags: z
      .array(z.object({ tag: z.string().min(1).max(120), reason: outputShortText }))
      .min(1)
      .max(count),
  });
}

export const rewriteOutputSchema = z.object({ text: outputText });

/** One required text per target platform: `{ variants: { instagram: "...", threads: "..." } }`. */
export function repurposeOutputSchema(platforms: readonly PlatformId[]) {
  return z.object({
    variants: z.object(Object.fromEntries(platforms.map((platform) => [platform, outputText]))),
  });
}

export function ideasOutputSchema(count: number) {
  return z.object({
    ideas: z
      .array(z.object({ title: outputShortText, angle: outputShortText, format: z.enum(IDEA_FORMATS) }))
      .min(1)
      .max(count),
  });
}

/** Key of the n-th item (1-based) in keyed outputs: `p1`, `p2`, ... or `c1`, `c2`, ... */
export function slotKey(prefix: "p" | "c", index: number): string {
  return `${prefix}${index}`;
}

/** One required draft per planned date: `{ posts: { p1: { theme, text }, p2: ... } }`. */
export function campaignOutputSchema(slotCount: number) {
  const draft = z.object({ theme: outputShortText, text: outputText });
  return z.object({
    posts: z.object(
      Object.fromEntries(Array.from({ length: slotCount }, (_unused, index) => [slotKey("p", index + 1), draft])),
    ),
  });
}

export const replyOutputSchema = z.object({ reply: outputText });

/**
 * One required result per comment: `{ results: { c1: { sentiment, score }, ... } }`.
 * `score` is the polarity from -1 (very negative) to 1 (very positive), the range of
 * `comments.sentiment_score`.
 */
export function sentimentOutputSchema(commentCount: number) {
  const result = z.object({ sentiment: z.enum(SENTIMENTS), score: z.number().min(-1).max(1) });
  return z.object({
    results: z.object(
      Object.fromEntries(
        Array.from({ length: commentCount }, (_unused, index) => [slotKey("c", index + 1), result]),
      ),
    ),
  });
}

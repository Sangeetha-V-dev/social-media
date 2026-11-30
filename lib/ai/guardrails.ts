import "server-only";

import type { PlatformId } from "@/config/platforms";

import { AIError } from "./errors";

/**
 * Input caps and output checks for AI features. docs/PROJECT_ARCHITECTURE.md section 8.3.
 *
 * AI output is untrusted plain text. Nothing here makes it safe to render as HTML; these
 * checks only refuse output that is empty, oversized, over a platform limit, or that
 * contains markup or claims the model cannot support.
 */

// ---------------------------------------------------------------------------
// Input caps (characters, counted as UTF-16 code units)
// ---------------------------------------------------------------------------

export const AI_INPUT_LIMITS = {
  topicChars: 500,
  audienceChars: 300,
  brandNotesChars: 1_000,
  goalChars: 1_000,
  /** Text to rewrite, repurpose or tag. */
  sourceTextChars: 5_000,
  /** The comment or message a reply is drafted for. */
  incomingTextChars: 2_000,
  authorNameChars: 100,
  /** A post passed as context (reply drafting, top posts for ideas). */
  contextPostChars: 2_000,
  /** Longer comments are shortened for classification; see `truncateForClassification`. */
  sentimentCommentChars: 1_000,
  sentimentBatchSize: 25,
  sentimentIdChars: 100,
  captionCount: 5,
  hashtagCount: 30,
  ideaCount: 10,
  topPosts: 5,
  targetPlatforms: 10,
  campaignPosts: 30,
  campaignDays: 92,
} as const;

/** No single generated text may be longer than this, whatever the platform allows. */
export const MAX_OUTPUT_TEXT_CHARS = 10_000;
/** Short fields: hashtag reasons, idea titles and angles, campaign themes. */
export const MAX_OUTPUT_SHORT_TEXT_CHARS = 300;

// ---------------------------------------------------------------------------
// Platform text limits
// ---------------------------------------------------------------------------

export type PlatformLimitsInput = {
  readonly maxTextLength: number;
  readonly maxHashtags?: number | null;
};

export type PlatformLimitSource =
  /** Passed in by the caller, normally from the platform adapter's capability matrix. */
  | "caller"
  /** A limit recorded in docs/SOCIAL_API_INTEGRATIONS.md. */
  | "documented"
  /** No limit is known for the platform: a conservative drafting cap of this library. */
  | "fallback";

export type PlatformTextLimits = {
  readonly platform: PlatformId;
  readonly maxTextLength: number;
  /** `null` when no hashtag limit is known. */
  readonly maxHashtags: number | null;
  readonly source: PlatformLimitSource;
};

export type PlatformLimitOverrides = Partial<Readonly<Record<PlatformId, PlatformLimitsInput>>>;

/**
 * Only limits that docs/SOCIAL_API_INTEGRATIONS.md states. Other platforms have no entry on
 * purpose: this library does not guess platform capabilities. Callers pass the adapter's
 * limits for them; without those, `AI_FALLBACK_TEXT_LIMIT` applies.
 */
export const DOCUMENTED_PLATFORM_LIMITS: Partial<Readonly<Record<PlatformId, PlatformLimitsInput>>> = {
  instagram: { maxTextLength: 2_200, maxHashtags: 30 },
  threads: { maxTextLength: 500 },
  telegram: { maxTextLength: 4_096 },
};

/** A drafting cap of this library, not a platform fact. Short enough to be safe everywhere. */
export const AI_FALLBACK_TEXT_LIMIT = 280;

export function getPlatformTextLimits(
  platform: PlatformId,
  overrides?: PlatformLimitOverrides,
): PlatformTextLimits {
  const override = overrides?.[platform];
  if (override !== undefined) {
    if (!Number.isInteger(override.maxTextLength) || override.maxTextLength < 1) {
      throw new AIError("input_rejected", `The text limit passed for ${platform} is not a positive whole number.`);
    }
    return {
      platform,
      maxTextLength: Math.min(override.maxTextLength, MAX_OUTPUT_TEXT_CHARS),
      maxHashtags: override.maxHashtags ?? null,
      source: "caller",
    };
  }
  const documented = DOCUMENTED_PLATFORM_LIMITS[platform];
  if (documented !== undefined) {
    return {
      platform,
      maxTextLength: documented.maxTextLength,
      maxHashtags: documented.maxHashtags ?? null,
      source: "documented",
    };
  }
  return { platform, maxTextLength: AI_FALLBACK_TEXT_LIMIT, maxHashtags: null, source: "fallback" };
}

// ---------------------------------------------------------------------------
// Text cleaning
// ---------------------------------------------------------------------------

// Zero-width space, direction marks, bidirectional overrides and isolates, byte-order mark.
// The zero-width joiner is kept: emoji sequences need it.
const INVISIBLE_FORMAT_CHARS = /[​‎‏‪-‮⁦-⁩﻿]/g;
// Every control character except line feed and tab.
const CONTROL_CHARS = /[^\P{Cc}\n\t]/gu;

/** Removes control and invisible formatting characters. Line feeds and tabs are kept. */
export function stripControlCharacters(text: string): string {
  return text.replace(/\r\n?/g, "\n").replace(CONTROL_CHARS, "").replace(INVISIBLE_FORMAT_CHARS, "");
}

/** Normalises user or platform text before it is put into a prompt. */
export function cleanInputText(text: string): string {
  return stripControlCharacters(text).trim();
}

export const TRUNCATION_MARKER = " [truncated]";

/**
 * Shortens text that is only read for classification or as background (a long comment, a
 * past post). Never used on text the user asked to have rewritten.
 */
export function truncateForClassification(text: string, maxChars: number): string {
  const cleaned = cleanInputText(text);
  if (cleaned.length <= maxChars) return cleaned;
  return `${cleaned.slice(0, Math.max(0, maxChars - TRUNCATION_MARKER.length)).trimEnd()}${TRUNCATION_MARKER}`;
}

// ---------------------------------------------------------------------------
// Output checks
// ---------------------------------------------------------------------------

const HTML_PATTERN = /<\/?[a-z][a-z0-9-]*(?:\s[^<>]*)?\/?>|<!--|<!doctype/i;

/** True when the text contains an HTML tag, comment or doctype. `a < b` and `<3` are fine. */
export function containsHtml(text: string): boolean {
  return HTML_PATTERN.test(text);
}

const HASHTAG_IN_TEXT = /(?<![\p{L}\p{N}_&])#[\p{L}\p{N}_]+/gu;

/** Number of hashtags in a piece of post text. */
export function countHashtags(text: string): number {
  return text.match(HASHTAG_IN_TEXT)?.length ?? 0;
}

export type OutputRejection = "empty" | "too_long" | "html" | "too_many_hashtags";

export type OutputCheck =
  | { readonly ok: true; readonly text: string }
  | { readonly ok: false; readonly reason: OutputRejection };

export type OutputTextRules = {
  /** UTF-16 code units, the strictest way to count: text that passes fits however a platform counts. */
  readonly maxLength: number;
  /** Refuse text with more hashtags than this. `null` or omitted: not checked. */
  readonly maxHashtags?: number | null;
};

/** Cleans one generated text and checks it. Does not throw. */
export function checkOutputText(raw: string, rules: OutputTextRules): OutputCheck {
  const text = stripControlCharacters(raw).trim();
  if (text === "") return { ok: false, reason: "empty" };
  if (text.length > Math.min(rules.maxLength, MAX_OUTPUT_TEXT_CHARS)) return { ok: false, reason: "too_long" };
  if (containsHtml(text)) return { ok: false, reason: "html" };
  if (rules.maxHashtags !== undefined && rules.maxHashtags !== null && countHashtags(text) > rules.maxHashtags) {
    return { ok: false, reason: "too_many_hashtags" };
  }
  return { ok: true, text };
}

const REJECTION_MESSAGES: Readonly<Record<OutputRejection, string>> = {
  empty: "The AI output was empty.",
  too_long: "The AI output was longer than allowed.",
  html: "The AI output contained HTML, which is not allowed.",
  too_many_hashtags: "The AI output contained more hashtags than the platform allows.",
};

export function outputRejectedError(reason: OutputRejection): AIError {
  return new AIError("output_rejected", REJECTION_MESSAGES[reason]);
}

/** Like `checkOutputText`, but throws `AIError('output_rejected')`. */
export function assertOutputText(raw: string, rules: OutputTextRules): string {
  const check = checkOutputText(raw, rules);
  if (!check.ok) throw outputRejectedError(check.reason);
  return check.text;
}

// ---------------------------------------------------------------------------
// Hashtags
// ---------------------------------------------------------------------------

const HASHTAG_BODY = /^[\p{L}\p{N}_]{1,100}$/u;
const DIGITS_ONLY = /^\p{N}+$/u;

/**
 * Returns the tag as `#word`, or `null` when it is not a usable hashtag (spaces,
 * punctuation, digits only, empty).
 */
export function normalizeHashtag(raw: string): string | null {
  const body = stripControlCharacters(raw).trim().replace(/^#+/, "").normalize("NFC");
  if (!HASHTAG_BODY.test(body) || DIGITS_ONLY.test(body)) return null;
  return `#${body}`;
}

const METRIC_CLAIM =
  /\d[\d.,]*\s*(?:%|k\b|m\b|bn\b|thousand|million|billion|views|impressions|followers|posts|likes|uses)|\b(?:reach|reaches|reached|impressions|trending|viral|engagement rate|search volume|popularity|most[- ]used|high[- ]traffic|high[- ]volume)\b/i;

/**
 * True when a hashtag reason claims popularity or reach. The model has no such data, so a
 * suggestion with such a reason is dropped instead of shown.
 */
export function containsMetricClaim(text: string): boolean {
  return METRIC_CLAIM.test(text);
}

export type HashtagSuggestion = { readonly tag: string; readonly reason: string };

export type HashtagCheckResult = {
  readonly hashtags: HashtagSuggestion[];
  /** Suggestions removed: invalid tag, duplicate, unusable reason, or over the limit. */
  readonly dropped: number;
};

/** Normalises, de-duplicates (case-insensitive) and caps a list of suggested hashtags. */
export function checkHashtagSuggestions(
  suggestions: readonly HashtagSuggestion[],
  maxCount: number,
): HashtagCheckResult {
  const seen = new Set<string>();
  const hashtags: HashtagSuggestion[] = [];
  for (const suggestion of suggestions) {
    if (hashtags.length >= maxCount) break;
    const tag = normalizeHashtag(suggestion.tag);
    if (tag === null) continue;
    const key = tag.toLowerCase();
    if (seen.has(key)) continue;
    const reason = checkOutputText(suggestion.reason, { maxLength: MAX_OUTPUT_SHORT_TEXT_CHARS });
    if (!reason.ok || containsMetricClaim(reason.text)) continue;
    seen.add(key);
    hashtags.push({ tag, reason: reason.text });
  }
  return { hashtags, dropped: suggestions.length - hashtags.length };
}

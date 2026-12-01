import "server-only";

import type { ZodType } from "zod";

/**
 * Provider-neutral contract of the AI library. docs/PROJECT_ARCHITECTURE.md section 8.1.
 * Features call `getAIProvider()` and these types; nothing outside `providers/` knows
 * which provider is behind them.
 */

/** Same values as the `ai_generations.kind` check constraint. */
export const AI_GENERATION_KINDS = [
  "caption",
  "hashtags",
  "rewrite",
  "repurpose",
  "ideas",
  "campaign",
  "reply",
  "sentiment",
] as const;

export type AIGenerationKind = (typeof AI_GENERATION_KINDS)[number];

/**
 * Credits charged per successful generation. Sentiment classification runs in the
 * background during engagement sync, not on a user's request, so it is not charged.
 */
export const AI_CREDIT_COSTS: Readonly<Record<AIGenerationKind, number>> = {
  caption: 1,
  hashtags: 1,
  rewrite: 1,
  repurpose: 1,
  ideas: 1,
  campaign: 1,
  reply: 1,
  sentiment: 0,
};

/** `default` reads `AI_MODEL_DEFAULT`, `fast` reads `AI_MODEL_FAST`. */
export type AIModelTier = "default" | "fast";

/**
 * - `stop`: the model finished.
 * - `length`: the output hit `maxOutputTokens` and is incomplete.
 * - `other`: anything else the provider reported.
 * A refusal is not a finish reason here: providers throw `AIError('refused')`.
 */
export type AIFinishReason = "stop" | "length" | "other";

/** `null` when the provider did not report a count. Never estimated. */
export type AIUsage = {
  readonly inputTokens: number | null;
  readonly outputTokens: number | null;
};

export type AIResultMeta = {
  /** Provider name, as stored in `ai_generations.provider`. */
  readonly provider: string;
  /** The model that answered, as reported by the provider. */
  readonly model: string;
  /** Summed over every HTTP call made for this result (including a repair call). */
  readonly usage: AIUsage;
  /** Wall-clock time of the whole call, including a retry or repair. */
  readonly latencyMs: number;
  readonly finishReason: AIFinishReason;
  /** The provider's request ID of the last call, when it sent one. */
  readonly requestId: string | null;
};

export type AITextResult = AIResultMeta & {
  /** Untrusted plain text. Never render as HTML. */
  readonly text: string;
};

export type AIObjectResult<T> = AIResultMeta & {
  /** Parsed and validated against the Zod schema. String fields are still untrusted text. */
  readonly object: T;
  /** True when the first output was malformed and the repair attempt produced this object. */
  readonly repaired: boolean;
};

export type AITextInput = {
  readonly system: string;
  readonly prompt: string;
  readonly maxOutputTokens: number;
  /**
   * Part of the documented interface. The Anthropic adapter does not send it: the current
   * Messages API version rejects sampling parameters.
   */
  readonly temperature?: number;
  /** Default `default`. */
  readonly tier?: AIModelTier;
};

export type AIObjectInput<T> = {
  readonly system: string;
  readonly prompt: string;
  readonly schema: ZodType<T>;
  readonly maxOutputTokens: number;
  /** Default `default`. */
  readonly tier?: AIModelTier;
};

export interface AIProvider {
  readonly name: string;
  /** The configured model ID for a tier. Used to log a call that failed before it answered. */
  modelFor(tier: AIModelTier): string;
  generateText(input: AITextInput): Promise<AITextResult>;
  generateObject<T>(input: AIObjectInput<T>): Promise<AIObjectResult<T>>;
}

/** What every versioned prompt builder in `prompts/` returns. */
export type BuiltPrompt = {
  readonly system: string;
  readonly prompt: string;
  /** For example `caption.v1`. Stored in `ai_generations.prompt_version`. */
  readonly version: string;
  readonly maxOutputTokens: number;
  readonly tier: AIModelTier;
};

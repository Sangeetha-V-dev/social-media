import type { PlatformId } from "@/config/platforms";
import type { AITone, CaptionLength, IdeaFormat, RewriteMode } from "@/lib/ai/schemas";

/**
 * Client-safe types and option lists of the AI studio. The option lists repeat the values of
 * lib/ai/schemas.ts (a server-only module); `satisfies` keeps them in step with it.
 *
 * Every text in a result is AI output: untrusted plain text. Render it as text only.
 */

export const AI_TOOLS = ["captions", "hashtags", "rewrite", "repurpose", "ideas", "campaign"] as const;
export type AiTool = (typeof AI_TOOLS)[number];

export const AI_TOOL_LABELS: Readonly<Record<AiTool, string>> = {
  captions: "Captions",
  hashtags: "Hashtags",
  rewrite: "Rewrite",
  repurpose: "Repurpose",
  ideas: "Ideas",
  campaign: "Campaign",
};

export function isAiTool(value: unknown): value is AiTool {
  return typeof value === "string" && (AI_TOOLS as readonly string[]).includes(value);
}

export const TONE_OPTIONS = [
  { value: "friendly", label: "Friendly" },
  { value: "professional", label: "Professional" },
  { value: "playful", label: "Playful" },
  { value: "bold", label: "Bold" },
  { value: "informative", label: "Informative" },
  { value: "inspirational", label: "Inspirational" },
] as const satisfies readonly { value: AITone; label: string }[];

export const CAPTION_LENGTH_OPTIONS = [
  { value: "short", label: "Short" },
  { value: "medium", label: "Medium" },
  { value: "long", label: "Long" },
] as const satisfies readonly { value: CaptionLength; label: string }[];

export const REWRITE_MODE_OPTIONS = [
  { value: "shorter", label: "Shorter" },
  { value: "longer", label: "Longer" },
  { value: "more_formal", label: "More formal" },
  { value: "friendlier", label: "Friendlier" },
  { value: "fix_grammar", label: "Fix grammar" },
] as const satisfies readonly { value: RewriteMode; label: string }[];

export const IDEA_FORMAT_LABELS: Readonly<Record<IdeaFormat, string>> = {
  text: "Text post",
  image: "Image",
  carousel: "Carousel",
  video: "Video",
  story: "Story",
  poll: "Poll",
};

/** Input caps shown by the forms. The server enforces the same numbers (lib/ai/guardrails.ts). */
export const AI_FORM_LIMITS = {
  topicChars: 500,
  audienceChars: 300,
  brandNotesChars: 1_000,
  goalChars: 1_000,
  sourceTextChars: 5_000,
  captionCount: 5,
  hashtagCount: 30,
  ideaCount: 10,
  targetPlatforms: 10,
  campaignPosts: 30,
  campaignDays: 92,
} as const;

/** AI credits of the workspace in the current calendar month (UTC). */
export type AiUsageDto = {
  used: number;
  /** Null when the plan sets no limit. */
  limit: number | null;
  /** Null when the plan sets no limit. Never negative. */
  remaining: number | null;
  /** First day of the month the numbers belong to, `YYYY-MM-DD`. */
  periodStart: string;
};

/** Whether AI tools can be used right now, and what to tell the user when they cannot. */
export type AiStatusDto = {
  available: boolean;
  /** True when the provider is the fake one: every result is placeholder text, not model output. */
  synthetic: boolean;
  /** Why AI is unavailable, as a sentence for the user. Null when it is available. */
  unavailableReason: string | null;
  /** Null when the usage could not be read; shown as "not available", never as zero. */
  usage: AiUsageDto | null;
};

/** Facts every successful generation returns next to its data. */
export type GenerationMeta = {
  /** Row in `ai_generations`. Null only when the result was produced but could not be logged. */
  generationId: string | null;
  /** True for the fake provider: label the result as synthetic test output. */
  synthetic: boolean;
  /** Credit usage after this generation. */
  usage: AiUsageDto;
  /** Items the guardrails removed (too long, HTML, invalid hashtag, ...). */
  dropped: number;
};

export type CaptionsResultDto = GenerationMeta & { captions: string[] };
export type HashtagsResultDto = GenerationMeta & { hashtags: { tag: string; reason: string }[] };
export type RewriteResultDto = GenerationMeta & { text: string };
export type RepurposeResultDto = GenerationMeta & {
  variants: { platform: PlatformId; text: string }[];
  /** Target platforms whose variant failed a check and was left out. */
  rejectedPlatforms: PlatformId[];
};
export type IdeasResultDto = GenerationMeta & { ideas: { title: string; angle: string; format: IdeaFormat }[] };

export type CampaignDraftDto = {
  /** Proposed posting date, `YYYY-MM-DD`. A suggestion: nothing is scheduled. */
  date: string;
  theme: string;
  text: string;
};

/** A campaign PLAN. No post exists yet: the user confirms before drafts are created. */
export type CampaignPlanDto = GenerationMeta & {
  drafts: CampaignDraftDto[];
  accountIds: string[];
};

/** An account a campaign draft can be addressed to. */
export type AiAccountOptionDto = {
  accountId: string;
  platform: PlatformId;
  displayName: string;
};

export const GENERATION_STATUSES = ["succeeded", "failed", "blocked"] as const;
export type GenerationStatus = (typeof GENERATION_STATUSES)[number];

export type RecentGenerationDto = {
  id: string;
  kind: string;
  status: GenerationStatus;
  creditsUsed: number;
  createdAt: string;
};

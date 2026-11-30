import "server-only";

import type { PlatformTextLimits } from "../guardrails";
import type { CaptionLength, ParsedCaptionInput } from "../schemas";
import type { BuiltPrompt } from "../types";
import { TONE_DESCRIPTIONS, dataBlock, joinSections, platformLimitLine, platformName, systemPrompt } from "./shared";

export const CAPTION_PROMPT_VERSION = "caption.v1";

const LENGTH_GUIDANCE: Readonly<Record<CaptionLength, string>> = {
  short: "Keep each caption to one or two short sentences.",
  medium: "Keep each caption to a short paragraph.",
  long: "Each caption may use several short paragraphs.",
};

export function buildCaptionPrompt(input: ParsedCaptionInput, limits: PlatformTextLimits): BuiltPrompt {
  return {
    version: CAPTION_PROMPT_VERSION,
    tier: "default",
    maxOutputTokens: 4_000,
    system: systemPrompt(
      "You write social media captions for a business. You return drafts that a person will review and edit before anything is published.",
    ),
    prompt: joinSections([
      `Write ${input.count} different caption${input.count === 1 ? "" : "s"} for ${platformName(input.platform)} about the topic in the data block "topic".`,
      `Tone: ${TONE_DESCRIPTIONS[input.tone]}. ${LENGTH_GUIDANCE[input.length]}`,
      `Hard limit for every caption, including hashtags. ${platformLimitLine(limits)}`,
      input.brandNotes === undefined
        ? undefined
        : 'Follow the style notes in the data block "brand_notes" where they describe voice and wording.',
      `Return JSON: {"captions": [string, ...]} with exactly ${input.count} item${input.count === 1 ? "" : "s"}.`,
      dataBlock("topic", input.topic),
      input.brandNotes === undefined ? undefined : dataBlock("brand_notes", input.brandNotes),
    ]),
  };
}

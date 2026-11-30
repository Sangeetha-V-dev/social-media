import "server-only";

import type { ParsedHashtagsInput } from "../schemas";
import type { BuiltPrompt } from "../types";
import { dataBlock, joinSections, platformName, systemPrompt } from "./shared";

export const HASHTAGS_PROMPT_VERSION = "hashtags.v1";

/** `count` is already capped to the platform's hashtag limit by the caller. */
export function buildHashtagsPrompt(input: ParsedHashtagsInput, count: number): BuiltPrompt {
  return {
    version: HASHTAGS_PROMPT_VERSION,
    tier: "fast",
    maxOutputTokens: 2_000,
    system: systemPrompt(
      "You suggest hashtags for a social media post. You have no data about how popular, common or effective any hashtag is, so you never claim reach, popularity or trends.",
    ),
    prompt: joinSections([
      `Suggest up to ${count} hashtags for the ${platformName(input.platform)} post in the data block "post_text".`,
      "Each hashtag is one word made of letters, digits or underscores, without spaces.",
      "For each hashtag give a reason of one short sentence that says how it relates to the content of the post. The reason must not mention popularity, reach, trends or numbers.",
      `Return JSON: {"hashtags": [{"tag": string, "reason": string}, ...]} with at most ${count} items and no duplicates.`,
      dataBlock("post_text", input.text),
    ]),
  };
}

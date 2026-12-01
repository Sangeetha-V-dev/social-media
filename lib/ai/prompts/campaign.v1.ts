import "server-only";

import type { ParsedCampaignInput } from "../schemas";
import { slotKey } from "../schemas";
import type { BuiltPrompt } from "../types";
import { dataBlock, joinSections, platformName, systemPrompt } from "./shared";

export const CAMPAIGN_PROMPT_VERSION = "campaign.v1";

/**
 * `dates` are the planned posting dates (`YYYY-MM-DD`), computed by the application.
 * The model writes one draft per date; it never chooses dates and nothing is scheduled.
 * `maxLength` is the shortest text limit among the target platforms.
 */
export function buildCampaignPrompt(
  input: ParsedCampaignInput,
  dates: readonly string[],
  maxLength: number,
): BuiltPrompt {
  const slots = dates.map((date, index) => `- ${slotKey("p", index + 1)}: ${date}`);
  return {
    version: CAMPAIGN_PROMPT_VERSION,
    tier: "default",
    maxOutputTokens: 8_000,
    system: systemPrompt(
      "You plan a series of social media posts for a business. Everything you write is a draft: a person reviews, edits and schedules each post. You never say that a post has been scheduled or published.",
    ),
    prompt: joinSections([
      `Write a series of ${dates.length} draft post${dates.length === 1 ? "" : "s"} that work towards the goal in the data block "goal".`,
      `The drafts will be adapted for: ${input.platforms.map(platformName).join(", ")}. Each draft text must be at most ${maxLength} characters.`,
      ["One draft per planned date:", ...slots].join("\n"),
      "The drafts should build on each other across the dates without repeating the same message. For each draft give a theme (a few words) and the post text.",
      input.brandNotes === undefined
        ? undefined
        : 'Follow the style notes in the data block "brand_notes" where they describe voice and wording.',
      `Return JSON: {"posts": {"${slotKey("p", 1)}": {"theme": string, "text": string}, ...}} with exactly one entry for each key listed above.`,
      dataBlock("goal", input.goal),
      input.brandNotes === undefined ? undefined : dataBlock("brand_notes", input.brandNotes),
    ]),
  };
}

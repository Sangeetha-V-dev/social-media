import "server-only";

import { IDEA_FORMATS, type ParsedIdeasInput } from "../schemas";
import type { BuiltPrompt } from "../types";
import { dataBlock, joinSections, systemPrompt } from "./shared";

export const IDEAS_PROMPT_VERSION = "ideas.v1";

export function buildIdeasPrompt(input: ParsedIdeasInput): BuiltPrompt {
  const topPosts = input.topPosts ?? [];
  return {
    version: IDEAS_PROMPT_VERSION,
    tier: "default",
    maxOutputTokens: 3_000,
    system: systemPrompt(
      "You suggest social media content ideas for a business. Ideas are starting points for a person to develop, not finished posts.",
    ),
    prompt: joinSections([
      `Suggest ${input.count} different content idea${input.count === 1 ? "" : "s"} about the topic in the data block "topic".`,
      input.audience === undefined ? undefined : 'The intended audience is described in the data block "audience".',
      topPosts.length === 0
        ? undefined
        : 'The data blocks named "past_post_..." are earlier posts of this business. Use them only to understand its subjects and voice. Do not copy them and do not comment on how they performed.',
      `For each idea give a title, an angle (one sentence that says what makes it worth posting) and a format, which is one of: ${IDEA_FORMATS.join(", ")}.`,
      `Return JSON: {"ideas": [{"title": string, "angle": string, "format": string}, ...]} with exactly ${input.count} item${input.count === 1 ? "" : "s"}.`,
      dataBlock("topic", input.topic),
      input.audience === undefined ? undefined : dataBlock("audience", input.audience),
      ...topPosts.map((post, index) => dataBlock(`past_post_${index + 1}`, post.text)),
    ]),
  };
}

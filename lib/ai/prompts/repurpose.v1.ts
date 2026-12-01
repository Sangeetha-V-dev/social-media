import "server-only";

import type { PlatformTextLimits } from "../guardrails";
import type { ParsedRepurposeInput } from "../schemas";
import type { BuiltPrompt } from "../types";
import { dataBlock, joinSections, platformLimitLine, systemPrompt } from "./shared";

export const REPURPOSE_PROMPT_VERSION = "repurpose.v1";

/** `limits` has one entry per target platform, in the order of `input.targetPlatforms`. */
export function buildRepurposePrompt(
  input: ParsedRepurposeInput,
  limits: readonly PlatformTextLimits[],
): BuiltPrompt {
  const keys = input.targetPlatforms.map((platform) => `"${platform}": string`).join(", ");
  return {
    version: REPURPOSE_PROMPT_VERSION,
    tier: "default",
    maxOutputTokens: 6_000,
    system: systemPrompt(
      "You adapt one social media post for other platforms. You keep the message and the language it is written in, and you adjust length and style to each platform. You return drafts that a person will review before anything is published.",
    ),
    prompt: joinSections([
      `Adapt the post in the data block "source_post" for each of these platforms. Write one version per platform.`,
      ["Hard limits per platform:", ...limits.map((limit) => `- ${platformLimitLine(limit)}`)].join("\n"),
      `Return JSON: {"variants": {${keys}}} with exactly these keys.`,
      dataBlock("source_post", input.text),
    ]),
  };
}

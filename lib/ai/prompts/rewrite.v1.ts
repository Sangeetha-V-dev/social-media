import "server-only";

import type { PlatformTextLimits } from "../guardrails";
import type { ParsedRewriteInput, RewriteMode } from "../schemas";
import type { BuiltPrompt } from "../types";
import { dataBlock, joinSections, platformLimitLine, systemPrompt } from "./shared";

export const REWRITE_PROMPT_VERSION = "rewrite.v1";

const MODE_INSTRUCTIONS: Readonly<Record<RewriteMode, string>> = {
  shorter: "Make it clearly shorter while keeping the main message.",
  longer: "Make it longer by developing the ideas that are already there. Do not add new facts.",
  more_formal: "Make the wording more formal. Keep the length similar.",
  friendlier: "Make the wording friendlier and warmer. Keep the length similar.",
  fix_grammar: "Fix grammar, spelling and punctuation only. Do not change the wording, tone or meaning otherwise.",
};

/** `maxLength` is the platform limit when a platform was given, otherwise the library's output cap. */
export function buildRewritePrompt(
  input: ParsedRewriteInput,
  maxLength: number,
  limits: PlatformTextLimits | undefined,
): BuiltPrompt {
  return {
    version: REWRITE_PROMPT_VERSION,
    tier: "fast",
    maxOutputTokens: 4_000,
    system: systemPrompt(
      "You rewrite social media text for a business. You keep the meaning, the language it is written in, and any links, mentions and hashtags unless the task says otherwise.",
    ),
    prompt: joinSections([
      `Rewrite the text in the data block "text". ${MODE_INSTRUCTIONS[input.mode]}`,
      limits === undefined
        ? `The result must be at most ${maxLength} characters.`
        : `Hard limit for the result. ${platformLimitLine(limits)}`,
      'Return JSON: {"text": string} with only the rewritten text.',
      dataBlock("text", input.text),
    ]),
  };
}

import "server-only";

import { env } from "@/config/env";

import { AINotConfiguredError, isAINotConfiguredError, type AINotConfiguredReason } from "./errors";
import { ANTHROPIC_PROVIDER_NAME, createAnthropicProvider } from "./providers/anthropic";
import { FAKE_PROVIDER_NAME, createFakeProvider } from "./providers/fake";
import type { AIProvider } from "./types";

/**
 * Chooses the AI provider from the server environment. Features call `getAIProvider()`
 * and never import a provider module.
 *
 * - `AI_PROVIDER=anthropic` (default): needs `AI_API_KEY` and `AI_MODEL_DEFAULT`.
 *   `AI_MODEL_FAST` falls back to `AI_MODEL_DEFAULT` when it is not set.
 * - `AI_PROVIDER=fake`: the synthetic provider for tests and local development. Refused in a
 *   production deployment.
 *
 * A new provider object is built per call; nothing is cached, so the key is not kept in
 * module state.
 */
export function getAIProvider(): AIProvider {
  const providerName = env.AI_PROVIDER.trim().toLowerCase();

  if (providerName === FAKE_PROVIDER_NAME) {
    if (env.VERCEL_ENV === "production") {
      throw new AINotConfiguredError(
        "fake_provider_in_production",
        "AI_PROVIDER=fake is not allowed in a production deployment.",
        "AI_PROVIDER",
      );
    }
    return createFakeProvider();
  }

  if (providerName === ANTHROPIC_PROVIDER_NAME) {
    const apiKey = env.AI_API_KEY;
    if (apiKey === undefined) {
      throw new AINotConfiguredError("missing_api_key", "AI is not configured: AI_API_KEY is not set.", "AI_API_KEY");
    }
    const defaultModel = env.AI_MODEL_DEFAULT;
    if (defaultModel === undefined) {
      throw new AINotConfiguredError(
        "missing_model",
        "AI is not configured: AI_MODEL_DEFAULT is not set.",
        "AI_MODEL_DEFAULT",
      );
    }
    return createAnthropicProvider({
      apiKey,
      models: { default: defaultModel, fast: env.AI_MODEL_FAST ?? defaultModel },
    });
  }

  // The configured name is not echoed: it is free text from the environment.
  throw new AINotConfiguredError(
    "unknown_provider",
    "AI is not configured: AI_PROVIDER names a provider this application does not support.",
    "AI_PROVIDER",
  );
}

export type AIAvailability =
  | { readonly available: true; readonly provider: string; readonly synthetic: boolean }
  | { readonly available: false; readonly reason: AINotConfiguredReason };

/**
 * Whether AI features can run, without throwing. Pages use it to disable AI buttons and,
 * when `synthetic` is true, to label results as placeholder output.
 */
export function getAIAvailability(): AIAvailability {
  try {
    const provider = getAIProvider();
    return { available: true, provider: provider.name, synthetic: provider.name === FAKE_PROVIDER_NAME };
  } catch (error) {
    if (isAINotConfiguredError(error)) return { available: false, reason: error.reason };
    throw error;
  }
}

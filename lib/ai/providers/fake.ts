import "server-only";

import { AIError } from "../errors";
import { toJsonSchema } from "../structured";
import type {
  AIModelTier,
  AIObjectInput,
  AIObjectResult,
  AIProvider,
  AITextInput,
  AITextResult,
  AIUsage,
} from "../types";

/**
 * FAKE provider. It calls no model and no network: it fills the requested shape with
 * placeholder text that is derived from a hash of the prompt, so the same input always
 * gives the same output.
 *
 * Used by tests, and for local development without an API key. It is selected only when
 * `AI_PROVIDER=fake`, and `getAIProvider()` refuses it in a production deployment.
 * Every string it produces carries `FAKE AI OUTPUT` (or the `FAKE_AI_` prefix where the
 * value must be a single word, as for hashtags) so nobody can mistake it for real output.
 * Its token counts are synthetic too (characters / 4).
 */

export const FAKE_PROVIDER_NAME = "fake";
export const FAKE_OUTPUT_MARKER = "FAKE AI OUTPUT";
export const FAKE_TOKEN_PREFIX = "FAKE_AI_";
export const FAKE_MODELS: Readonly<Record<AIModelTier, string>> = {
  default: "fake-default",
  fast: "fake-fast",
};

const MAX_FAKE_ARRAY_ITEMS = 10;
const DEFAULT_FAKE_ARRAY_ITEMS = 2;

/** FNV-1a, 32 bit. Not cryptographic: only a stable fingerprint. */
function hash(value: string): number {
  let result = 0x811c9dc5;
  for (let index = 0; index < value.length; index += 1) {
    result ^= value.charCodeAt(index);
    result = Math.imul(result, 0x01000193);
  }
  return result >>> 0;
}

function shortHash(value: string): string {
  return hash(value).toString(16).padStart(8, "0").slice(0, 6);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function fakeString(node: Record<string, unknown>, path: readonly string[], seed: string): string {
  const fingerprint = shortHash(`${seed}|${path.join(".")}`);
  const key = [...path].reverse().find((segment) => !/^\d+$/.test(segment)) ?? "value";
  // Hashtags must be one word, so they get the prefix form instead of the sentence form.
  const text =
    key === "tag"
      ? `${FAKE_TOKEN_PREFIX}${fingerprint}`
      : `[${FAKE_OUTPUT_MARKER} - not written by a model] ${path.join(".")} ${fingerprint}`;
  const maxLength = asNumber(node.maxLength);
  return maxLength === undefined ? text : text.slice(0, maxLength);
}

function fakeNumber(node: Record<string, unknown>, path: readonly string[], seed: string): number {
  const minimum = asNumber(node.minimum);
  const maximum = asNumber(node.maximum);
  if (node.type === "integer") return minimum ?? Math.min(1, maximum ?? 1);
  if (minimum !== undefined && maximum !== undefined) {
    const fraction = (hash(`${seed}|${path.join(".")}`) % 1001) / 1000;
    return Math.round((minimum + fraction * (maximum - minimum)) * 1000) / 1000;
  }
  return minimum ?? maximum ?? 0;
}

function synthesize(node: unknown, path: readonly string[], seed: string): unknown {
  if (!isRecord(node)) return null;
  if ("const" in node) return node.const;
  if (Array.isArray(node.enum) && node.enum.length > 0) {
    return node.enum[hash(`${seed}|${path.join(".")}`) % node.enum.length];
  }
  for (const key of ["anyOf", "oneOf"] as const) {
    const options: unknown = node[key];
    if (Array.isArray(options) && options.length > 0) {
      const chosen = options.find((option) => isRecord(option) && option.type !== "null") ?? options[0];
      return synthesize(chosen, path, seed);
    }
  }

  switch (node.type) {
    case "object": {
      const properties = isRecord(node.properties) ? node.properties : {};
      return Object.fromEntries(
        Object.entries(properties).map(([name, child]) => [name, synthesize(child, [...path, name], seed)]),
      );
    }
    case "array": {
      const minItems = asNumber(node.minItems) ?? 0;
      const wanted = asNumber(node.maxItems) ?? Math.max(minItems, DEFAULT_FAKE_ARRAY_ITEMS);
      const count = Math.max(minItems, Math.min(wanted, MAX_FAKE_ARRAY_ITEMS));
      return Array.from({ length: count }, (_unused, index) =>
        synthesize(node.items, [...path, String(index)], seed),
      );
    }
    case "string":
      return fakeString(node, path, seed);
    case "number":
    case "integer":
      return fakeNumber(node, path, seed);
    case "boolean":
      return false;
    default:
      return null;
  }
}

function fakeUsage(input: string, output: string): AIUsage {
  return { inputTokens: Math.ceil(input.length / 4), outputTokens: Math.ceil(output.length / 4) };
}

export function createFakeProvider(): AIProvider {
  function meta(tier: AIModelTier | undefined, input: string, output: string) {
    return {
      provider: FAKE_PROVIDER_NAME,
      model: FAKE_MODELS[tier ?? "default"],
      usage: fakeUsage(input, output),
      latencyMs: 0,
      finishReason: "stop",
      requestId: null,
    } as const;
  }

  async function generateText(input: AITextInput): Promise<AITextResult> {
    const seed = `${input.system}\n${input.prompt}`;
    const text = `[${FAKE_OUTPUT_MARKER} - not written by a model] text ${shortHash(seed)}`;
    return { ...meta(input.tier, seed, text), text };
  }

  async function generateObject<T>(input: AIObjectInput<T>): Promise<AIObjectResult<T>> {
    const seed = `${input.system}\n${input.prompt}`;
    const candidate = synthesize(toJsonSchema(input.schema), [], seed);
    const parsed = input.schema.safeParse(candidate);
    if (!parsed.success) {
      throw new AIError("invalid_output", "The fake AI provider cannot produce a value for this schema.");
    }
    return {
      ...meta(input.tier, seed, JSON.stringify(candidate)),
      object: parsed.data,
      repaired: false,
    };
  }

  return {
    name: FAKE_PROVIDER_NAME,
    modelFor: (tier) => FAKE_MODELS[tier],
    generateText,
    generateObject,
  };
}

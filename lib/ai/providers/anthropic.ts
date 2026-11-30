import "server-only";

import { z, type ZodType } from "zod";

import { logger as defaultLogger, type Logger } from "@/lib/logger";

import { AIError } from "../errors";
import { parseStructuredOutput, toProviderJsonSchema, type JsonSchemaObject } from "../structured";
import type {
  AIFinishReason,
  AIModelTier,
  AIObjectInput,
  AIObjectResult,
  AIProvider,
  AITextInput,
  AITextResult,
  AIUsage,
} from "../types";

/**
 * Anthropic Messages API adapter, written against the official API reference
 * (`POST /v1/messages`, API version 2026-10-21). Plain `fetch`; no SDK dependency.
 *
 * - Model IDs come from configuration (`AI_MODEL_DEFAULT`, `AI_MODEL_FAST`); none is named here.
 * - No sampling parameters are sent: this API version rejects `temperature`, `top_p` and `top_k`.
 * - No `thinking` or `effort` parameter is sent, because which values a model accepts depends
 *   on the configured model. Models that think by default spend part of `max_tokens` on it,
 *   so the prompt builders leave headroom and a cut-off reply is reported as `truncated`.
 * - Structured output uses `output_config.format` (JSON Schema) and is validated again with
 *   Zod; malformed output gets one repair request.
 * - One retry on transient failures (network, 408, 409, 429, 5xx). A timeout is not retried:
 *   the user is already waiting.
 * - Nothing here logs the key, the prompt or the model's reply. Log entries carry the model,
 *   HTTP status, the provider's error type and its request ID.
 */

export const ANTHROPIC_PROVIDER_NAME = "anthropic";
export const ANTHROPIC_MESSAGES_URL = "https://api.anthropic.com/v1/messages";
export const ANTHROPIC_API_VERSION = "2026-10-21";

const DEFAULT_TIMEOUT_MS = 60_000;
const DEFAULT_RETRY_DELAY_MS = 1_000;
/** A `retry-after` longer than this is not waited for inside a user request. */
const DEFAULT_MAX_RETRY_DELAY_MS = 5_000;
const MAX_ATTEMPTS = 2;

export type AnthropicProviderConfig = {
  readonly apiKey: string;
  readonly models: Readonly<Record<AIModelTier, string>>;
  /** Per-attempt timeout. Default 60 s. */
  readonly timeoutMs?: number;
  /** Wait before the single retry when the provider sent no `retry-after`. Default 1 s. */
  readonly retryDelayMs?: number;
  readonly maxRetryDelayMs?: number;
  /** For tests. Default: the global `fetch`. */
  readonly fetch?: typeof fetch;
  /** For tests. */
  readonly sleep?: (ms: number) => Promise<void>;
  /** For tests. Milliseconds. */
  readonly now?: () => number;
  readonly logger?: Logger;
};

type AnthropicMessage = { readonly role: "user" | "assistant"; readonly content: string };

type AnthropicRequestBody = {
  readonly model: string;
  readonly max_tokens: number;
  readonly system: string;
  readonly messages: readonly AnthropicMessage[];
  readonly output_config?: {
    readonly format: { readonly type: "json_schema"; readonly schema: JsonSchemaObject };
  };
};

const tokenCount = z.number().int().nonnegative().nullish();

const messageResponseSchema = z.object({
  model: z.string().min(1),
  content: z.array(z.object({ type: z.string(), text: z.string().optional() })),
  stop_reason: z.string().nullable(),
  usage: z.object({ input_tokens: tokenCount, output_tokens: tokenCount }).optional(),
});

const errorResponseSchema = z.object({
  error: z.object({ type: z.string() }),
  request_id: z.string().optional(),
});

type CallResult = {
  readonly text: string;
  readonly model: string;
  readonly stopReason: string | null;
  readonly usage: AIUsage;
  readonly requestId: string | null;
};

function addTokens(a: number | null, b: number | null): number | null {
  if (a === null && b === null) return null;
  return (a ?? 0) + (b ?? 0);
}

function addUsage(a: AIUsage, b: AIUsage): AIUsage {
  return {
    inputTokens: addTokens(a.inputTokens, b.inputTokens),
    outputTokens: addTokens(a.outputTokens, b.outputTokens),
  };
}

function toFinishReason(stopReason: string | null): AIFinishReason {
  if (stopReason === "end_turn" || stopReason === "stop_sequence") return "stop";
  if (stopReason === "max_tokens") return "length";
  return "other";
}

function parseRetryAfterSeconds(header: string | null): number | undefined {
  if (header === null) return undefined;
  const seconds = Number(header);
  return Number.isFinite(seconds) && seconds >= 0 ? seconds : undefined;
}

function isRetryableStatus(status: number): boolean {
  return status === 408 || status === 409 || status === 429 || status >= 500;
}

function errorForStatus(
  status: number,
  errorType: string | undefined,
  options: { retryable: boolean; requestId: string | null; retryAfterSeconds: number | undefined },
): AIError {
  const detail = errorType === undefined ? `HTTP ${status}` : `HTTP ${status}, ${errorType}`;
  const base = { status, ...options };
  if (status === 401 || status === 403) {
    return new AIError("auth", `The AI provider rejected the credentials (${detail}).`, base);
  }
  if (status === 429) {
    return new AIError("rate_limited", `The AI provider is rate limiting requests (${detail}).`, base);
  }
  if (status === 529 || errorType === "overloaded_error") {
    return new AIError("overloaded", `The AI provider is overloaded (${detail}).`, base);
  }
  if (status >= 500 || status === 408 || status === 409) {
    return new AIError("provider_error", `The AI provider failed (${detail}).`, base);
  }
  return new AIError("invalid_request", `The AI provider rejected the request (${detail}).`, base);
}

function assertValidInput(input: { system: string; prompt: string; maxOutputTokens: number }): void {
  if (!Number.isInteger(input.maxOutputTokens) || input.maxOutputTokens < 1) {
    throw new AIError("input_rejected", "maxOutputTokens must be a positive whole number.");
  }
  if (input.prompt.trim() === "") {
    throw new AIError("input_rejected", "The prompt is empty.");
  }
}

export function createAnthropicProvider(config: AnthropicProviderConfig): AIProvider {
  const fetchImpl = config.fetch ?? fetch;
  const timeoutMs = config.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const retryDelayMs = config.retryDelayMs ?? DEFAULT_RETRY_DELAY_MS;
  const maxRetryDelayMs = config.maxRetryDelayMs ?? DEFAULT_MAX_RETRY_DELAY_MS;
  const sleep =
    config.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const now = config.now ?? (() => Date.now());
  const log = config.logger ?? defaultLogger;

  async function attempt(body: AnthropicRequestBody): Promise<CallResult> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let status: number;
    let requestId: string | null;
    let retryAfterSeconds: number | undefined;
    let shouldRetryHeader: string | null;
    let raw: string;
    try {
      const response = await fetchImpl(ANTHROPIC_MESSAGES_URL, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-api-key": config.apiKey,
          "anthropic-version": ANTHROPIC_API_VERSION,
        },
        body: JSON.stringify(body),
        signal: controller.signal,
        cache: "no-store",
      });
      status = response.status;
      requestId = response.headers.get("request-id");
      retryAfterSeconds = parseRetryAfterSeconds(response.headers.get("retry-after"));
      shouldRetryHeader = response.headers.get("x-should-retry");
      raw = await response.text();
    } catch {
      // The underlying error is not attached: nothing from the request may leak into logs.
      if (controller.signal.aborted) {
        throw new AIError("timeout", `The AI provider did not answer within ${timeoutMs} ms.`);
      }
      throw new AIError("network", "The AI provider could not be reached.", { retryable: true });
    } finally {
      clearTimeout(timer);
    }

    let json: unknown;
    try {
      json = JSON.parse(raw) as unknown;
    } catch {
      json = undefined;
    }

    if (status < 200 || status >= 300) {
      const parsedError = errorResponseSchema.safeParse(json);
      const errorType = parsedError.success ? parsedError.data.error.type : undefined;
      const id = requestId ?? (parsedError.success ? (parsedError.data.request_id ?? null) : null);
      const retryable = isRetryableStatus(status) && shouldRetryHeader !== "false";
      throw errorForStatus(status, errorType, { retryable, requestId: id, retryAfterSeconds });
    }

    const parsed = messageResponseSchema.safeParse(json);
    if (!parsed.success) {
      throw new AIError("provider_error", "The AI provider returned a response in an unexpected shape.", {
        status,
        requestId,
      });
    }
    const message = parsed.data;
    const usage: AIUsage = {
      inputTokens: message.usage?.input_tokens ?? null,
      outputTokens: message.usage?.output_tokens ?? null,
    };
    if (message.stop_reason === "refusal") {
      throw new AIError("refused", "The AI provider declined this request.", { status, requestId, usage });
    }
    const text = message.content
      .filter((block) => block.type === "text" && typeof block.text === "string")
      .map((block) => block.text ?? "")
      .join("");
    return { text, model: message.model, stopReason: message.stop_reason, usage, requestId };
  }

  async function call(body: AnthropicRequestBody): Promise<CallResult> {
    for (let attemptNumber = 1; ; attemptNumber += 1) {
      try {
        return await attempt(body);
      } catch (error) {
        if (!(error instanceof AIError)) throw error;
        const delayMs =
          error.retryAfterSeconds === undefined ? retryDelayMs : error.retryAfterSeconds * 1000;
        const willRetry = error.retryable && attemptNumber < MAX_ATTEMPTS && delayMs <= maxRetryDelayMs;
        log.warn("ai.provider.request_failed", {
          provider: ANTHROPIC_PROVIDER_NAME,
          model: body.model,
          code: error.code,
          status: error.status,
          requestId: error.requestId,
          attempt: attemptNumber,
          willRetry,
        });
        if (!willRetry) throw error;
        await sleep(delayMs);
      }
    }
  }

  function baseBody(
    input: { system: string; prompt: string; maxOutputTokens: number; tier?: AIModelTier },
    messages: readonly AnthropicMessage[],
  ): AnthropicRequestBody {
    return {
      model: config.models[input.tier ?? "default"],
      max_tokens: input.maxOutputTokens,
      system: input.system,
      messages,
    };
  }

  async function generateText(input: AITextInput): Promise<AITextResult> {
    assertValidInput(input);
    const startedAt = now();
    const result = await call(baseBody(input, [{ role: "user", content: input.prompt }]));
    return {
      provider: ANTHROPIC_PROVIDER_NAME,
      model: result.model,
      text: result.text,
      usage: result.usage,
      latencyMs: now() - startedAt,
      finishReason: toFinishReason(result.stopReason),
      requestId: result.requestId,
    };
  }

  async function generateObject<T>(input: AIObjectInput<T>): Promise<AIObjectResult<T>> {
    assertValidInput(input);
    const startedAt = now();
    const schema: ZodType<T> = input.schema;
    const outputConfig = {
      format: { type: "json_schema", schema: toProviderJsonSchema(schema) },
    } as const;
    const userMessage: AnthropicMessage = { role: "user", content: input.prompt };

    const first = await call({ ...baseBody(input, [userMessage]), output_config: outputConfig });
    const finish = (result: CallResult, usage: AIUsage, object: T, repaired: boolean) => ({
      provider: ANTHROPIC_PROVIDER_NAME,
      model: result.model,
      object,
      repaired,
      usage,
      latencyMs: now() - startedAt,
      finishReason: toFinishReason(result.stopReason),
      requestId: result.requestId,
    });

    if (first.stopReason === "max_tokens") {
      throw new AIError("truncated", "The AI output was cut off before it was complete.", {
        requestId: first.requestId,
        usage: first.usage,
      });
    }
    const firstParse = parseStructuredOutput(first.text, schema);
    if (firstParse.ok) return finish(first, first.usage, firstParse.value, false);

    // One repair attempt: show the model its own reply and the rule violations (paths only).
    const repair = await call({
      ...baseBody(input, [
        userMessage,
        { role: "assistant", content: first.text.trim() === "" ? "(empty reply)" : first.text },
        {
          role: "user",
          content: [
            "Your previous reply did not match the required JSON schema.",
            "Problems:",
            ...firstParse.issues.map((issue) => `- ${issue}`),
            "Reply again with only the corrected JSON document. Do not add any other text.",
          ].join("\n"),
        },
      ]),
      output_config: outputConfig,
    });
    const usage = addUsage(first.usage, repair.usage);
    const repairParse =
      repair.stopReason === "max_tokens"
        ? ({ ok: false, issues: [] } as const)
        : parseStructuredOutput(repair.text, schema);
    if (!repairParse.ok) {
      throw new AIError("invalid_output", "The AI output did not match the expected format.", {
        requestId: repair.requestId,
        usage,
      });
    }
    return finish(repair, usage, repairParse.value, true);
  }

  return {
    name: ANTHROPIC_PROVIDER_NAME,
    modelFor: (tier) => config.models[tier],
    generateText,
    generateObject,
  };
}

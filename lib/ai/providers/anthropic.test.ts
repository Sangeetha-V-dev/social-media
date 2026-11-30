import { describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { createLogger } from "@/lib/logger";

import { AIError } from "../errors";
import { ANTHROPIC_API_VERSION, ANTHROPIC_MESSAGES_URL, createAnthropicProvider } from "./anthropic";

// No test in this file reaches the network: `fetch` is always a mock.

const API_KEY = "test-key-NEVER-LOG-9f3a7c";
const USER_TEXT = "PRIVATE-USER-CONTENT-71b2";
const MODELS = { default: "configured-default-model", fast: "configured-fast-model" } as const;

type FetchMock = ReturnType<typeof vi.fn<typeof fetch>>;

function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", "request-id": "req_test_1", ...headers },
  });
}

function message(text: string, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: "msg_1",
    type: "message",
    role: "assistant",
    model: "configured-default-model",
    content: [{ type: "text", text }],
    stop_reason: "end_turn",
    usage: { input_tokens: 12, output_tokens: 7 },
    ...overrides,
  };
}

function apiError(type: string): Record<string, unknown> {
  return { type: "error", error: { type, message: `echo ${USER_TEXT}` }, request_id: "req_err_1" };
}

function setup(responses: ReadonlyArray<Response | Error>, options: { timeoutMs?: number } = {}) {
  const queue = [...responses];
  const fetchMock: FetchMock = vi.fn<typeof fetch>(async () => {
    const next = queue.shift();
    if (next === undefined) throw new Error("Unexpected extra fetch call");
    if (next instanceof Error) throw next;
    return next;
  });
  const logLines: string[] = [];
  const sleep = vi.fn(async () => {});
  let clock = 1_000;
  const provider = createAnthropicProvider({
    apiKey: API_KEY,
    models: MODELS,
    fetch: fetchMock,
    sleep,
    now: () => (clock += 25),
    timeoutMs: options.timeoutMs,
    logger: createLogger({ sink: (_level, line) => logLines.push(line), minLevel: "debug" }),
  });
  return { provider, fetchMock, sleep, logLines };
}

function requestOf(fetchMock: FetchMock, index = 0) {
  const call = fetchMock.mock.calls[index];
  if (call === undefined) throw new Error(`No fetch call ${index}`);
  const [url, init] = call;
  return {
    url,
    init,
    headers: new Headers(init?.headers),
    body: JSON.parse(String(init?.body)) as Record<string, unknown>,
  };
}

async function captureError(promise: Promise<unknown>): Promise<AIError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof AIError) return error;
    throw error;
  }
  throw new Error("Expected the call to fail");
}

const textInput = { system: "You are a test.", prompt: `Say hi about ${USER_TEXT}`, maxOutputTokens: 321 };
const objectSchema = z.object({ captions: z.array(z.string().min(1).max(50)).min(1).max(3) });
const objectInput = { ...textInput, schema: objectSchema };

describe("anthropic adapter: request shape", () => {
  it("posts to the Messages API with the documented headers and body", async () => {
    const { provider, fetchMock } = setup([jsonResponse(message("Hello"))]);
    await provider.generateText(textInput);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const request = requestOf(fetchMock);
    expect(request.url).toBe(ANTHROPIC_MESSAGES_URL);
    expect(request.url).toBe("https://api.anthropic.com/v1/messages");
    expect(request.init?.method).toBe("POST");
    expect(request.headers.get("x-api-key")).toBe(API_KEY);
    expect(request.headers.get("anthropic-version")).toBe(ANTHROPIC_API_VERSION);
    expect(request.headers.get("content-type")).toBe("application/json");
    expect(request.init?.signal).toBeInstanceOf(AbortSignal);
    expect(request.body).toEqual({
      model: "configured-default-model",
      max_tokens: 321,
      system: "You are a test.",
      messages: [{ role: "user", content: `Say hi about ${USER_TEXT}` }],
    });
  });

  it("takes the model from configuration by tier", async () => {
    const { provider, fetchMock } = setup([jsonResponse(message("a")), jsonResponse(message("b"))]);
    await provider.generateText({ ...textInput, tier: "fast" });
    await provider.generateText({ ...textInput, tier: "default" });
    expect(requestOf(fetchMock, 0).body.model).toBe("configured-fast-model");
    expect(requestOf(fetchMock, 1).body.model).toBe("configured-default-model");
    expect(provider.modelFor("fast")).toBe("configured-fast-model");
  });

  it("never sends sampling or thinking parameters", async () => {
    const { provider, fetchMock } = setup([jsonResponse(message("Hello"))]);
    await provider.generateText({ ...textInput, temperature: 0.2 });
    const body = requestOf(fetchMock).body;
    for (const key of ["temperature", "top_p", "top_k", "thinking", "stream"]) {
      expect(body).not.toHaveProperty(key);
    }
  });

  it("sends the JSON schema as output_config.format for structured output", async () => {
    const { provider, fetchMock } = setup([jsonResponse(message('{"captions":["one"]}'))]);
    await provider.generateObject(objectInput);
    expect(requestOf(fetchMock).body.output_config).toEqual({
      format: {
        type: "json_schema",
        schema: {
          type: "object",
          properties: { captions: { type: "array", items: { type: "string" } } },
          required: ["captions"],
          additionalProperties: false,
        },
      },
    });
  });

  it("rejects a bad token budget or an empty prompt before calling the provider", async () => {
    const { provider, fetchMock } = setup([]);
    expect((await captureError(provider.generateText({ ...textInput, maxOutputTokens: 0 }))).code).toBe("input_rejected");
    expect((await captureError(provider.generateText({ ...textInput, prompt: "  " }))).code).toBe("input_rejected");
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("anthropic adapter: success", () => {
  it("returns text with usage, model, latency, finish reason and request ID", async () => {
    const { provider } = setup([
      jsonResponse(
        message("Hello", {
          content: [
            { type: "thinking", thinking: "", signature: "sig" },
            { type: "text", text: "Hello" },
            { type: "text", text: " there" },
          ],
        }),
      ),
    ]);
    expect(await provider.generateText(textInput)).toEqual({
      provider: "anthropic",
      model: "configured-default-model",
      text: "Hello there",
      usage: { inputTokens: 12, outputTokens: 7 },
      latencyMs: 25,
      finishReason: "stop",
      requestId: "req_test_1",
    });
  });

  it("reports missing usage as null, never as an estimate", async () => {
    const { provider } = setup([jsonResponse(message("Hello", { usage: undefined }))]);
    expect((await provider.generateText(textInput)).usage).toEqual({ inputTokens: null, outputTokens: null });
  });

  it("maps max_tokens to the 'length' finish reason for text", async () => {
    const { provider } = setup([jsonResponse(message("Hel", { stop_reason: "max_tokens" }))]);
    expect((await provider.generateText(textInput)).finishReason).toBe("length");
  });

  it("returns a validated object and drops extra keys", async () => {
    const { provider, fetchMock } = setup([jsonResponse(message('{"captions":["one","two"],"extra":"x"}'))]);
    const result = await provider.generateObject(objectInput);
    expect(result.object).toEqual({ captions: ["one", "two"] });
    expect(result.repaired).toBe(false);
    expect(result.usage).toEqual({ inputTokens: 12, outputTokens: 7 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe("anthropic adapter: repair attempt", () => {
  it("asks once more when the output is malformed and returns the repaired object", async () => {
    const { provider, fetchMock } = setup([
      jsonResponse(message('{"captions": "not an array"}')),
      jsonResponse(message('{"captions":["fixed"]}', { usage: { input_tokens: 40, output_tokens: 5 } })),
    ]);
    const result = await provider.generateObject(objectInput);

    expect(result.object).toEqual({ captions: ["fixed"] });
    expect(result.repaired).toBe(true);
    expect(result.usage).toEqual({ inputTokens: 52, outputTokens: 12 });
    expect(fetchMock).toHaveBeenCalledTimes(2);

    const repair = requestOf(fetchMock, 1).body;
    const messages = repair.messages as { role: string; content: string }[];
    expect(messages.map((item) => item.role)).toEqual(["user", "assistant", "user"]);
    expect(messages[0]?.content).toBe(textInput.prompt);
    expect(messages[1]?.content).toBe('{"captions": "not an array"}');
    expect(messages[2]?.content).toContain("did not match the required JSON schema");
    expect(messages[2]?.content).toContain("captions");
    expect(repair.output_config).toBeDefined();
  });

  it("repairs output that is not JSON at all", async () => {
    const { provider } = setup([
      jsonResponse(message("Sure! Here are some captions.")),
      jsonResponse(message('{"captions":["fixed"]}')),
    ]);
    expect((await provider.generateObject(objectInput)).repaired).toBe(true);
  });

  it("fails with invalid_output after one failed repair, without a third call", async () => {
    const { provider, fetchMock } = setup([
      jsonResponse(message('{"captions": []}')),
      jsonResponse(message('{"captions": [""]}')),
    ]);
    const error = await captureError(provider.generateObject(objectInput));
    expect(error.code).toBe("invalid_output");
    expect(error.usage).toEqual({ inputTokens: 24, outputTokens: 14 });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("reports truncated structured output without a repair call", async () => {
    const { provider, fetchMock } = setup([jsonResponse(message('{"captions": ["on', { stop_reason: "max_tokens" }))]);
    const error = await captureError(provider.generateObject(objectInput));
    expect(error.code).toBe("truncated");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe("anthropic adapter: retries", () => {
  it.each([
    [429, "rate_limit_error"],
    [500, "api_error"],
    [503, "api_error"],
    [529, "overloaded_error"],
  ])("retries once after HTTP %i and succeeds", async (status, type) => {
    const { provider, fetchMock, sleep } = setup([jsonResponse(apiError(type), status), jsonResponse(message("ok"))]);
    expect((await provider.generateText(textInput)).text).toBe("ok");
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(sleep).toHaveBeenCalledTimes(1);
  });

  it("retries once after a network failure", async () => {
    const { provider, fetchMock } = setup([new TypeError("fetch failed"), jsonResponse(message("ok"))]);
    expect((await provider.generateText(textInput)).text).toBe("ok");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("gives up after the single retry", async () => {
    const { provider, fetchMock } = setup([
      jsonResponse(apiError("rate_limit_error"), 429),
      jsonResponse(apiError("rate_limit_error"), 429),
    ]);
    const error = await captureError(provider.generateText(textInput));
    expect(error.code).toBe("rate_limited");
    expect(error.status).toBe(429);
    expect(error.retryable).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("maps a repeated 529 to 'overloaded' and a repeated 500 to 'provider_error'", async () => {
    const overloaded = setup([jsonResponse(apiError("overloaded_error"), 529), jsonResponse(apiError("overloaded_error"), 529)]);
    expect((await captureError(overloaded.provider.generateText(textInput))).code).toBe("overloaded");
    const failed = setup([jsonResponse(apiError("api_error"), 500), jsonResponse(apiError("api_error"), 500)]);
    expect((await captureError(failed.provider.generateText(textInput))).code).toBe("provider_error");
  });

  it("waits for a short retry-after", async () => {
    const { provider, sleep } = setup([
      jsonResponse(apiError("rate_limit_error"), 429, { "retry-after": "2" }),
      jsonResponse(message("ok")),
    ]);
    await provider.generateText(textInput);
    expect(sleep).toHaveBeenCalledWith(2_000);
  });

  it("does not hold the request for a long retry-after", async () => {
    const { provider, fetchMock, sleep } = setup([jsonResponse(apiError("rate_limit_error"), 429, { "retry-after": "120" })]);
    const error = await captureError(provider.generateText(textInput));
    expect(error.code).toBe("rate_limited");
    expect(error.retryAfterSeconds).toBe(120);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(sleep).not.toHaveBeenCalled();
  });

  it("honours x-should-retry: false", async () => {
    const { provider, fetchMock } = setup([jsonResponse(apiError("api_error"), 500, { "x-should-retry": "false" })]);
    expect((await captureError(provider.generateText(textInput))).code).toBe("provider_error");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe("anthropic adapter: failures that are not retried", () => {
  it.each([
    [400, "invalid_request_error", "invalid_request"],
    [401, "authentication_error", "auth"],
    [403, "permission_error", "auth"],
    [404, "not_found_error", "invalid_request"],
    [413, "request_too_large", "invalid_request"],
  ] as const)("HTTP %i (%s) fails once as '%s'", async (status, type, code) => {
    const { provider, fetchMock, sleep } = setup([jsonResponse(apiError(type), status)]);
    const error = await captureError(provider.generateText(textInput));
    expect(error.code).toBe(code);
    expect(error.status).toBe(status);
    expect(error.retryable).toBe(false);
    expect(error.requestId).toBe("req_test_1");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(sleep).not.toHaveBeenCalled();
  });

  it("times out, aborts the request and does not retry", async () => {
    let aborted = false;
    const fetchMock = vi.fn<typeof fetch>(
      (_url, init) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            aborted = true;
            reject(new DOMException("The operation was aborted.", "AbortError"));
          });
        }),
    );
    const provider = createAnthropicProvider({
      apiKey: API_KEY,
      models: MODELS,
      fetch: fetchMock,
      timeoutMs: 20,
      logger: createLogger({ sink: () => {} }),
    });
    const error = await captureError(provider.generateText(textInput));
    expect(error.code).toBe("timeout");
    expect(aborted).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("treats a refusal as a typed error and keeps the token usage", async () => {
    const { provider } = setup([jsonResponse(message("", { content: [], stop_reason: "refusal" }))]);
    const error = await captureError(provider.generateObject(objectInput));
    expect(error.code).toBe("refused");
    expect(error.usage).toEqual({ inputTokens: 12, outputTokens: 7 });
  });

  it("rejects a 200 response in an unexpected shape", async () => {
    const { provider } = setup([jsonResponse({ hello: "world" })]);
    expect((await captureError(provider.generateText(textInput))).code).toBe("provider_error");
    const html = setup([new Response("<html>gateway</html>", { status: 200 })]);
    expect((await captureError(html.provider.generateText(textInput))).code).toBe("provider_error");
  });
});

describe("anthropic adapter: secrets and user content", () => {
  it("keeps the key, the prompt and the provider's message out of errors and logs", async () => {
    const { provider, logLines } = setup([jsonResponse(apiError("invalid_request_error"), 400)]);
    const error = await captureError(provider.generateText(textInput));

    const exposed = [error.message, JSON.stringify(error), String(error.stack), ...logLines].join("\n");
    expect(exposed).not.toContain(API_KEY);
    expect(exposed).not.toContain(USER_TEXT);
    expect(error.cause).toBeUndefined();

    expect(logLines).toHaveLength(1);
    expect(JSON.parse(logLines[0] ?? "{}")).toMatchObject({
      level: "warn",
      message: "ai.provider.request_failed",
      provider: "anthropic",
      model: "configured-default-model",
      code: "invalid_request",
      status: 400,
      requestId: "req_test_1",
      attempt: 1,
      willRetry: false,
    });
  });

  it("does not log successful calls or expose the key in results", async () => {
    const { provider, logLines } = setup([jsonResponse(message("Hello"))]);
    const result = await provider.generateText(textInput);
    expect(logLines).toHaveLength(0);
    expect(JSON.stringify(result)).not.toContain(API_KEY);
  });

  it("does not leak the key when the network fails", async () => {
    const { provider, logLines } = setup([
      new TypeError(`fetch failed for key ${API_KEY}`),
      new TypeError(`fetch failed for key ${API_KEY}`),
    ]);
    const error = await captureError(provider.generateText(textInput));
    expect(error.code).toBe("network");
    expect([error.message, String(error.stack), JSON.stringify(error), ...logLines].join("\n")).not.toContain(API_KEY);
  });
});

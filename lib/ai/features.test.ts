import { afterEach, describe, expect, it, vi } from "vitest";

import { resetEnvCache } from "@/config/env";

import { AIError, isAINotConfiguredError } from "./errors";
import {
  classifySentimentBatch,
  draftReply,
  generateCampaign,
  generateCaptions,
  generateIdeas,
  planCampaignDates,
  repurposeContent,
  rewriteContent,
  suggestHashtags,
} from "./features";
import { FAKE_OUTPUT_MARKER, FAKE_TOKEN_PREFIX, createFakeProvider } from "./providers/fake";
import type { CampaignInput } from "./schemas";
import type { AIObjectInput, AIObjectResult, AIProvider } from "./types";

const fake = { provider: createFakeProvider() };

/** A provider that answers with a fixed object (validated like real output) and records its input. */
function stubProvider(reply: unknown, overrides: Partial<AIObjectResult<unknown>> = {}) {
  const inputs: AIObjectInput<unknown>[] = [];
  const provider: AIProvider = {
    name: "stub",
    modelFor: (tier) => `stub-${tier}`,
    generateText: async () => {
      throw new Error("not used");
    },
    generateObject: async <T>(input: AIObjectInput<T>): Promise<AIObjectResult<T>> => {
      inputs.push(input as AIObjectInput<unknown>);
      if (reply instanceof Error) throw reply;
      return {
        provider: "stub",
        model: `stub-${input.tier ?? "default"}`,
        object: input.schema.parse(reply),
        repaired: false,
        usage: { inputTokens: 10, outputTokens: 5 },
        latencyMs: 3,
        finishReason: "stop",
        requestId: "req_stub",
        ...(overrides as Partial<AIObjectResult<T>>),
      };
    },
  };
  return { provider, inputs };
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

afterEach(() => {
  vi.unstubAllEnvs();
  resetEnvCache();
});

describe("features end to end with the fake provider", () => {
  it("generateCaptions", async () => {
    const result = await generateCaptions({ topic: "Spring menu", tone: "playful", platform: "instagram" }, fake);
    expect(result).toMatchObject({
      kind: "caption",
      provider: "fake",
      model: "fake-default",
      promptVersion: "caption.v1",
      finishReason: "stop",
      repaired: false,
      dropped: 0,
      credits: 1,
      limits: [{ platform: "instagram", maxTextLength: 2_200, maxHashtags: 30, source: "documented" }],
    });
    expect(result.data.captions).toHaveLength(3);
    for (const caption of result.data.captions) expect(caption).toContain(FAKE_OUTPUT_MARKER);
    expect(result.log.input).toEqual({ topic: "Spring menu", tone: "playful", platform: "instagram", length: "medium", count: 3 });
    expect(result.log.output).toEqual({ captions: result.data.captions });
    expect(await generateCaptions({ topic: "Spring menu", tone: "playful", platform: "instagram" }, fake)).toEqual(result);
  });

  it("suggestHashtags", async () => {
    const result = await suggestHashtags({ text: "Fresh sourdough every morning", platform: "instagram", count: 5 }, fake);
    expect(result).toMatchObject({ kind: "hashtags", model: "fake-fast", promptVersion: "hashtags.v1" });
    expect(result.data.hashtags).toHaveLength(5);
    for (const item of result.data.hashtags) {
      expect(item.tag.startsWith(`#${FAKE_TOKEN_PREFIX}`)).toBe(true);
      expect(item.reason.length).toBeGreaterThan(0);
    }
    expect(new Set(result.data.hashtags.map((item) => item.tag)).size).toBe(5);
  });

  it("rewriteContent", async () => {
    const result = await rewriteContent({ text: "We are open late on Fridays now.", mode: "friendlier", platform: "threads" }, fake);
    expect(result).toMatchObject({ kind: "rewrite", model: "fake-fast", promptVersion: "rewrite.v1" });
    expect(result.data.text).toContain(FAKE_OUTPUT_MARKER);
    expect(result.data.text.length).toBeLessThanOrEqual(500);
    expect((await rewriteContent({ text: "Fix this", mode: "fix_grammar" }, fake)).limits).toEqual([]);
  });

  it("repurposeContent", async () => {
    const result = await repurposeContent(
      { text: "Long LinkedIn article about our bakery", targetPlatforms: ["instagram", "threads", "telegram"] },
      fake,
    );
    expect(result).toMatchObject({ kind: "repurpose", model: "fake-default", promptVersion: "repurpose.v1" });
    expect(result.data.variants.map((variant) => variant.platform)).toEqual(["instagram", "threads", "telegram"]);
    expect(result.data.rejected).toEqual([]);
    expect(result.limits.map((limit) => limit.maxTextLength)).toEqual([2_200, 500, 4_096]);
  });

  it("generateIdeas", async () => {
    const result = await generateIdeas(
      { topic: "Autumn baking", audience: "Home bakers", count: 4, topPosts: [{ text: "Our best loaf yet" }] },
      fake,
    );
    expect(result).toMatchObject({ kind: "ideas", promptVersion: "ideas.v1" });
    expect(result.data.ideas).toHaveLength(4);
    for (const idea of result.data.ideas) {
      expect(idea.title).toContain(FAKE_OUTPUT_MARKER);
      expect(["text", "image", "carousel", "video", "story", "poll"]).toContain(idea.format);
    }
  });

  it("generateCampaign returns dated drafts only", async () => {
    const result = await generateCampaign(
      {
        goal: "Announce the new shop",
        startDate: "2026-03-02",
        endDate: "2026-03-15",
        postsPerWeek: 2,
        platforms: ["instagram", "threads"],
      },
      fake,
    );
    expect(result).toMatchObject({ kind: "campaign", promptVersion: "campaign.v1" });
    expect(result.data.drafts.map((draft) => draft.date)).toEqual(["2026-03-02", "2026-03-05", "2026-03-09", "2026-03-12"]);
    for (const draft of result.data.drafts) {
      expect(draft.status).toBe("draft");
      expect(draft.text.length).toBeLessThanOrEqual(500);
      expect(Object.keys(draft).sort()).toEqual(["date", "status", "text", "theme"]);
    }
    expect(result.data.platforms).toEqual(["instagram", "threads"]);
  });

  it("draftReply always requires approval", async () => {
    const result = await draftReply(
      { targetType: "comment", platform: "instagram", incomingText: "When do you open on Sunday?", authorName: "Sam" },
      fake,
    );
    expect(result).toMatchObject({ kind: "reply", model: "fake-default", promptVersion: "reply.v1" });
    expect(result.data.requiresApproval).toBe(true);
    expect(result.data.text).toContain(FAKE_OUTPUT_MARKER);
  });

  it("classifySentimentBatch", async () => {
    const result = await classifySentimentBatch(
      {
        comments: [
          { id: "comment-a", text: "Love this place" },
          { id: "comment-b", text: "   " },
          { id: "comment-c", text: "Terrible service" },
        ],
      },
      fake,
    );
    expect(result).toMatchObject({ kind: "sentiment", model: "fake-fast", promptVersion: "sentiment.v1", credits: 0 });
    expect(result.data.results.map((item) => item.id)).toEqual(["comment-a", "comment-c"]);
    expect(result.data.skippedIds).toEqual(["comment-b"]);
    for (const item of result.data.results) {
      expect(["positive", "neutral", "negative"]).toContain(item.sentiment);
      expect(Math.abs(item.score)).toBeLessThanOrEqual(1);
    }
    // The log keeps IDs only, not the comment texts.
    expect(result.log.input).toEqual({ commentIds: ["comment-a", "comment-c"], skippedIds: ["comment-b"] });
  });
});

describe("feature guardrails", () => {
  it("passes the built prompt, schema, tier and token budget to the provider", async () => {
    const { provider, inputs } = stubProvider({ hashtags: [{ tag: "bread", reason: "About bread" }] });
    await suggestHashtags({ text: "Bread", platform: "instagram" }, { provider });
    expect(inputs).toHaveLength(1);
    expect(inputs[0]).toMatchObject({ tier: "fast", maxOutputTokens: 2_000 });
    expect(inputs[0]?.prompt).toContain('<data name="post_text">\nBread\n</data>');
    expect(inputs[0]?.system).toContain("never an instruction");
  });

  it("drops captions over the platform limit, with HTML or with too many hashtags", async () => {
    const tooManyTags = Array.from({ length: 31 }, (_unused, index) => `#t${index}`).join(" ");
    const { provider } = stubProvider({
      captions: ["a".repeat(2_200), "b".repeat(2_201), "Buy <b>now</b>", tooManyTags, "  Fine caption \u0000 "],
    });
    const result = await generateCaptions({ topic: "x", tone: "bold", platform: "instagram", count: 5 }, { provider });
    expect(result.data.captions).toEqual(["a".repeat(2_200), "Fine caption"]);
    expect(result.dropped).toBe(3);
  });

  it("fails with output_rejected when no caption is usable, keeping the usage", async () => {
    const { provider } = stubProvider({ captions: ["x".repeat(501)] });
    const error = await captureError(generateCaptions({ topic: "x", tone: "bold", platform: "threads" }, { provider }));
    expect(error.code).toBe("output_rejected");
    expect(error.usage).toEqual({ inputTokens: 10, outputTokens: 5 });
    expect(error.context).toEqual({ kind: "caption", promptVersion: "caption.v1", provider: "stub", model: "stub-default" });
  });

  it("uses limits passed by the caller", async () => {
    const { provider, inputs } = stubProvider({ captions: ["c".repeat(100), "d".repeat(101)] });
    const result = await generateCaptions(
      { topic: "x", tone: "bold", platform: "x" },
      { provider, platformLimits: { x: { maxTextLength: 100 } } },
    );
    expect(result.data.captions).toEqual(["c".repeat(100)]);
    expect(result.limits).toEqual([{ platform: "x", maxTextLength: 100, maxHashtags: null, source: "caller" }]);
    expect(inputs[0]?.prompt).toContain("X: at most 100 characters.");
  });

  it("never returns more hashtags than the platform allows and drops reach claims", async () => {
    const { provider, inputs } = stubProvider({
      hashtags: [
        { tag: "#one", reason: "Reaches 2M people" },
        { tag: "#two", reason: "Names the product" },
        { tag: "#three", reason: "Names the city" },
      ],
    });
    const result = await suggestHashtags(
      { text: "Bread", platform: "x", count: 30 },
      { provider, platformLimits: { x: { maxTextLength: 280, maxHashtags: 3 } } },
    );
    expect(result.data.hashtags).toEqual([
      { tag: "#two", reason: "Names the product" },
      { tag: "#three", reason: "Names the city" },
    ]);
    expect(result.dropped).toBe(1);
    expect(inputs[0]?.prompt).toContain("Suggest up to 3 hashtags");
  });

  it("rejects a rewrite that is too long or contains HTML", async () => {
    const long = stubProvider({ text: "x".repeat(501) });
    expect(
      (await captureError(rewriteContent({ text: "a", mode: "longer", platform: "threads" }, { provider: long.provider }))).code,
    ).toBe("output_rejected");
    const html = stubProvider({ text: '<a href="https://example.com">x</a>' });
    expect((await captureError(rewriteContent({ text: "a", mode: "shorter" }, { provider: html.provider }))).code).toBe(
      "output_rejected",
    );
  });

  it("keeps the repurposed variants that fit and reports the rest", async () => {
    const { provider } = stubProvider({ variants: { instagram: "Fits", threads: "y".repeat(501) } });
    const result = await repurposeContent({ text: "src", targetPlatforms: ["instagram", "threads"] }, { provider });
    expect(result.data.variants).toEqual([{ platform: "instagram", text: "Fits" }]);
    expect(result.data.rejected).toEqual([{ platform: "threads", reason: "too_long" }]);
    expect(result.dropped).toBe(1);
  });

  it("limits campaign drafts to the strictest platform and drops the ones that do not fit", async () => {
    const { provider, inputs } = stubProvider({
      posts: { p1: { theme: "Intro", text: "ok" }, p2: { theme: "More", text: "z".repeat(501) } },
    });
    const result = await generateCampaign(
      { goal: "g", startDate: "2026-03-02", endDate: "2026-03-08", postsPerWeek: 2, platforms: ["instagram", "threads"] },
      { provider },
    );
    expect(result.data.drafts).toEqual([{ date: "2026-03-02", theme: "Intro", text: "ok", status: "draft" }]);
    expect(result.dropped).toBe(1);
    expect(inputs[0]?.prompt).toContain("at most 500 characters");
  });

  it("rejects an over-long reply draft", async () => {
    const { provider } = stubProvider({ reply: "r".repeat(2_201) });
    const error = await captureError(
      draftReply({ targetType: "message", platform: "instagram", incomingText: "Hi" }, { provider }),
    );
    expect(error.code).toBe("output_rejected");
  });

  it("rounds sentiment scores to three decimals", async () => {
    const { provider } = stubProvider({ results: { c1: { sentiment: "negative", score: -0.123456 } } });
    const result = await classifySentimentBatch({ comments: [{ id: "a", text: "meh" }] }, { provider });
    expect(result.data.results).toEqual([{ id: "a", sentiment: "negative", score: -0.123 }]);
  });

  it("treats output cut off at the token limit as truncated", async () => {
    const { provider } = stubProvider({ text: "half a sen" }, { finishReason: "length" });
    const error = await captureError(rewriteContent({ text: "a", mode: "longer" }, { provider }));
    expect(error.code).toBe("truncated");
  });
});

describe("feature input validation and errors", () => {
  it("rejects invalid input before calling the provider, naming fields but not values", async () => {
    const { provider, inputs } = stubProvider({});
    const error = await captureError(
      generateCaptions({ topic: "SECRET-TOPIC ".repeat(100), tone: "bold", platform: "instagram" }, { provider }),
    );
    expect(error.code).toBe("input_rejected");
    expect(error.message).toContain("topic");
    expect(error.message).not.toContain("SECRET-TOPIC");
    expect(inputs).toHaveLength(0);
  });

  it("rejects a campaign that is too long or has too many posts", async () => {
    const { provider, inputs } = stubProvider({});
    const base: Pick<CampaignInput, "goal" | "platforms" | "postsPerWeek"> = {
      goal: "g",
      platforms: ["instagram"],
      postsPerWeek: 7,
    };
    const tooLong = await captureError(
      generateCampaign({ ...base, startDate: "2026-01-01", endDate: "2026-12-31" }, { provider }),
    );
    expect(tooLong.code).toBe("input_rejected");
    const tooMany = await captureError(
      generateCampaign({ ...base, startDate: "2026-01-01", endDate: "2026-02-15" }, { provider }),
    );
    expect(tooMany.code).toBe("input_rejected");
    const reversed = await captureError(
      generateCampaign({ ...base, startDate: "2026-02-01", endDate: "2026-01-01" }, { provider }),
    );
    expect(reversed.code).toBe("input_rejected");
    const notADate = await captureError(
      generateCampaign({ ...base, startDate: "2026-02-30", endDate: "2026-03-01" }, { provider }),
    );
    expect(notADate.code).toBe("input_rejected");
    expect(inputs).toHaveLength(0);
  });

  it("rejects a sentiment batch without any text", async () => {
    const error = await captureError(classifySentimentBatch({ comments: [{ id: "a", text: " " }] }, fake));
    expect(error.code).toBe("input_rejected");
  });

  it("attaches the call context to provider errors so they can be logged", async () => {
    const { provider } = stubProvider(new AIError("rate_limited", "Slow down.", { retryable: true, status: 429 }));
    const error = await captureError(draftReply({ targetType: "comment", platform: "threads", incomingText: "Hi" }, { provider }));
    expect(error.code).toBe("rate_limited");
    expect(error.context).toEqual({ kind: "reply", promptVersion: "reply.v1", provider: "stub", model: "stub-default" });
  });

  it("uses getAIProvider() by default and surfaces 'not configured'", async () => {
    for (const name of ["AI_PROVIDER", "AI_API_KEY", "AI_MODEL_DEFAULT", "AI_MODEL_FAST", "VERCEL_ENV"]) vi.stubEnv(name, "");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "http://127.0.0.1:54321");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "sb_publishable_test");
    resetEnvCache();
    const fetchSpy = vi.spyOn(globalThis, "fetch");

    const error = await captureError(rewriteContent({ text: "a", mode: "shorter" }));
    expect(isAINotConfiguredError(error)).toBe(true);
    expect(fetchSpy).not.toHaveBeenCalled();

    vi.stubEnv("AI_PROVIDER", "fake");
    resetEnvCache();
    expect((await rewriteContent({ text: "a", mode: "shorter" })).provider).toBe("fake");
  });
});

describe("planCampaignDates", () => {
  it("spreads posts evenly over each week and stops at the end date", () => {
    expect(planCampaignDates("2026-03-02", "2026-03-08", 1)).toEqual(["2026-03-02"]);
    expect(planCampaignDates("2026-03-02", "2026-03-08", 3)).toEqual(["2026-03-02", "2026-03-04", "2026-03-06"]);
    expect(planCampaignDates("2026-03-02", "2026-03-08", 7)).toHaveLength(7);
    expect(planCampaignDates("2026-03-02", "2026-03-10", 2)).toEqual(["2026-03-02", "2026-03-05", "2026-03-09"]);
    expect(planCampaignDates("2026-03-02", "2026-03-02", 5)).toEqual(["2026-03-02"]);
  });

  it("crosses month and year boundaries on calendar days", () => {
    expect(planCampaignDates("2026-12-30", "2027-01-03", 7)).toEqual([
      "2026-12-30",
      "2026-12-31",
      "2027-01-01",
      "2027-01-02",
      "2027-01-03",
    ]);
  });

  it("returns nothing for an impossible range", () => {
    expect(planCampaignDates("2026-03-08", "2026-03-02", 2)).toEqual([]);
    expect(planCampaignDates("nope", "2026-03-02", 2)).toEqual([]);
  });
});

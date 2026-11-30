import { describe, expect, it } from "vitest";

import { PLATFORM_IDS } from "@/config/platforms";

import { AIError } from "./errors";
import {
  AI_FALLBACK_TEXT_LIMIT,
  AI_INPUT_LIMITS,
  MAX_OUTPUT_TEXT_CHARS,
  assertOutputText,
  checkHashtagSuggestions,
  checkOutputText,
  cleanInputText,
  containsHtml,
  containsMetricClaim,
  countHashtags,
  getPlatformTextLimits,
  normalizeHashtag,
  stripControlCharacters,
  truncateForClassification,
} from "./guardrails";
import { captionInputSchema, hashtagsInputSchema, sentimentBatchInputSchema } from "./schemas";

describe("getPlatformTextLimits", () => {
  it("returns the documented limits", () => {
    expect(getPlatformTextLimits("instagram")).toEqual({
      platform: "instagram",
      maxTextLength: 2_200,
      maxHashtags: 30,
      source: "documented",
    });
    expect(getPlatformTextLimits("threads")).toMatchObject({ maxTextLength: 500, maxHashtags: null });
    expect(getPlatformTextLimits("telegram")).toMatchObject({ maxTextLength: 4_096, source: "documented" });
  });

  it("uses the short fallback cap, marked as such, when no limit is documented", () => {
    expect(getPlatformTextLimits("linkedin")).toEqual({
      platform: "linkedin",
      maxTextLength: AI_FALLBACK_TEXT_LIMIT,
      maxHashtags: null,
      source: "fallback",
    });
  });

  it("has a positive limit for every platform", () => {
    for (const platform of PLATFORM_IDS) {
      expect(getPlatformTextLimits(platform).maxTextLength).toBeGreaterThan(0);
    }
  });

  it("prefers limits passed by the caller", () => {
    expect(getPlatformTextLimits("x", { x: { maxTextLength: 123, maxHashtags: 4 } })).toEqual({
      platform: "x",
      maxTextLength: 123,
      maxHashtags: 4,
      source: "caller",
    });
    expect(getPlatformTextLimits("x", { x: { maxTextLength: 1_000_000 } }).maxTextLength).toBe(MAX_OUTPUT_TEXT_CHARS);
  });

  it("rejects a nonsensical caller limit", () => {
    expect(() => getPlatformTextLimits("x", { x: { maxTextLength: 0 } })).toThrow(AIError);
    expect(() => getPlatformTextLimits("x", { x: { maxTextLength: 10.5 } })).toThrow(AIError);
  });
});

describe("stripControlCharacters", () => {
  it("removes control and invisible formatting characters but keeps line breaks, tabs and emoji joiners", () => {
    const family = "\u{1F468}‍\u{1F469}‍\u{1F467}";
    const input = `a\u0000b\u0007c\u001Bd\u007Fe\u0085f​g‮h﻿i\r\nj\tk ${family}`;
    expect(stripControlCharacters(input)).toBe(`abcdefghi\nj\tk ${family}`);
  });

  it("cleanInputText also trims", () => {
    expect(cleanInputText("  \u0000 hello \n")).toBe("hello");
  });
});

describe("truncateForClassification", () => {
  it("leaves short text alone and marks shortened text", () => {
    expect(truncateForClassification("short", 20)).toBe("short");
    const result = truncateForClassification("x".repeat(50), 30);
    expect(result).toHaveLength(30);
    expect(result.endsWith(" [truncated]")).toBe(true);
  });
});

describe("checkOutputText at the limit boundaries", () => {
  it.each([
    ["instagram", 2_200],
    ["threads", 500],
    ["telegram", 4_096],
    ["linkedin", AI_FALLBACK_TEXT_LIMIT],
  ] as const)("%s: accepts exactly %i characters and rejects one more", (platform, limit) => {
    const { maxTextLength } = getPlatformTextLimits(platform);
    expect(maxTextLength).toBe(limit);
    expect(checkOutputText("a".repeat(limit), { maxLength: maxTextLength })).toEqual({ ok: true, text: "a".repeat(limit) });
    expect(checkOutputText("a".repeat(limit + 1), { maxLength: maxTextLength })).toEqual({ ok: false, reason: "too_long" });
  });

  it("measures the length after cleaning", () => {
    expect(checkOutputText(`  ${"a".repeat(500)}​ \n`, { maxLength: 500 }).ok).toBe(true);
  });

  it("counts UTF-16 code units, the strictest measure", () => {
    // 250 emoji are 500 code units.
    expect(checkOutputText("\u{1F600}".repeat(250), { maxLength: 500 }).ok).toBe(true);
    expect(checkOutputText("\u{1F600}".repeat(251), { maxLength: 500 }).ok).toBe(false);
  });

  it("never allows more than the absolute output cap", () => {
    expect(checkOutputText("a".repeat(MAX_OUTPUT_TEXT_CHARS + 1), { maxLength: 1_000_000 })).toEqual({
      ok: false,
      reason: "too_long",
    });
  });

  it("rejects empty and whitespace-only output", () => {
    expect(checkOutputText("", { maxLength: 10 })).toEqual({ ok: false, reason: "empty" });
    expect(checkOutputText(" \n\t​", { maxLength: 10 })).toEqual({ ok: false, reason: "empty" });
  });

  it("rejects HTML", () => {
    expect(checkOutputText("Hi <b>there</b>", { maxLength: 100 })).toEqual({ ok: false, reason: "html" });
  });

  it("enforces the hashtag limit at its boundary", () => {
    const tags = (count: number) => Array.from({ length: count }, (_unused, index) => `#tag${index}`).join(" ");
    expect(checkOutputText(tags(30), { maxLength: 2_200, maxHashtags: 30 }).ok).toBe(true);
    expect(checkOutputText(tags(31), { maxLength: 2_200, maxHashtags: 30 })).toEqual({
      ok: false,
      reason: "too_many_hashtags",
    });
    expect(checkOutputText(tags(31), { maxLength: 2_200, maxHashtags: null }).ok).toBe(true);
  });

  it("assertOutputText throws a typed error", () => {
    expect(assertOutputText(" ok ", { maxLength: 5 })).toBe("ok");
    try {
      assertOutputText("<script>alert(1)</script>", { maxLength: 100 });
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(AIError);
      expect((error as AIError).code).toBe("output_rejected");
    }
  });
});

describe("containsHtml", () => {
  it.each(["<p>x</p>", "<br/>", "<img src=x onerror=alert(1)>", "<!-- c -->", "<A HREF='x'>y</A>", "<!DOCTYPE html>"])(
    "flags %s",
    (text) => {
      expect(containsHtml(text)).toBe(true);
    },
  );

  it.each(["I <3 bread", "2 < 3 and 5 > 4", "a <- b", "use the > key", "<3<3<3"])("allows %s", (text) => {
    expect(containsHtml(text)).toBe(false);
  });
});

describe("hashtags", () => {
  it("counts hashtags in text", () => {
    expect(countHashtags("Fresh #bread and #Brot_2 today! #")).toBe(2);
    expect(countHashtags("no tags, issue#12, a&#39;b")).toBe(0);
  });

  it("normalises valid tags", () => {
    expect(normalizeHashtag("bread")).toBe("#bread");
    expect(normalizeHashtag("##Sourdough_2026 ")).toBe("#Sourdough_2026");
    expect(normalizeHashtag("#café")).toBe("#café");
    expect(normalizeHashtag("#パン")).toBe("#パン");
  });

  it("rejects unusable tags", () => {
    for (const tag of ["", "#", "two words", "#a-b", "#2026", "<b>x</b>", "#ok!", `#${"a".repeat(101)}`]) {
      expect(normalizeHashtag(tag)).toBeNull();
    }
  });

  it("detects reach and popularity claims", () => {
    for (const reason of [
      "Reaches 2M people",
      "Trending this week",
      "Used in 500k posts",
      "High engagement rate",
      "Gets 40% more views",
      "A viral tag",
    ]) {
      expect(containsMetricClaim(reason)).toBe(true);
    }
    for (const reason of ["Names the product in the post", "Matches the baking theme", "The city mentioned in the text"]) {
      expect(containsMetricClaim(reason)).toBe(false);
    }
  });

  it("drops invalid, duplicate and metric-claiming suggestions and caps the count", () => {
    const result = checkHashtagSuggestions(
      [
        { tag: "#Bread", reason: "The post is about bread" },
        { tag: "bread", reason: "Duplicate in another case" },
        { tag: "#not a tag", reason: "Has spaces" },
        { tag: "#viralbake", reason: "Reaches 2M people" },
        { tag: "#html", reason: "<b>bold</b>" },
        { tag: "#sourdough", reason: "Names the bread type" },
        { tag: "#bakery", reason: "Where it is sold" },
      ],
      2,
    );
    expect(result.hashtags).toEqual([
      { tag: "#Bread", reason: "The post is about bread" },
      { tag: "#sourdough", reason: "Names the bread type" },
    ]);
    expect(result.dropped).toBe(5);
  });
});

describe("input caps", () => {
  it("accepts a topic at the cap and rejects one character more", () => {
    const base = { tone: "friendly", platform: "instagram" } as const;
    expect(captionInputSchema.safeParse({ ...base, topic: "a".repeat(AI_INPUT_LIMITS.topicChars) }).success).toBe(true);
    expect(captionInputSchema.safeParse({ ...base, topic: "a".repeat(AI_INPUT_LIMITS.topicChars + 1) }).success).toBe(false);
  });

  it("rejects empty input, unknown options and out-of-range counts", () => {
    const base = { topic: "Bread", tone: "friendly", platform: "instagram" } as const;
    expect(captionInputSchema.safeParse({ ...base, topic: " \u0000 " }).success).toBe(false);
    expect(captionInputSchema.safeParse({ ...base, tone: "sarcastic" }).success).toBe(false);
    expect(captionInputSchema.safeParse({ ...base, platform: "myspace" }).success).toBe(false);
    expect(captionInputSchema.safeParse({ ...base, count: 6 }).success).toBe(false);
    expect(hashtagsInputSchema.safeParse({ text: "x", platform: "instagram", count: 31 }).success).toBe(false);
  });

  it("cleans control characters from input", () => {
    const parsed = captionInputSchema.parse({ topic: " Bread\u0000 ‮news ", tone: "bold", platform: "x" });
    expect(parsed.topic).toBe("Bread news");
    expect(parsed.count).toBe(3);
    expect(parsed.length).toBe("medium");
  });

  it("caps the sentiment batch size and shortens long comments", () => {
    const comment = (index: number) => ({ id: `id-${index}`, text: "ok" });
    const tooMany = Array.from({ length: AI_INPUT_LIMITS.sentimentBatchSize + 1 }, (_unused, index) => comment(index));
    expect(sentimentBatchInputSchema.safeParse({ comments: tooMany }).success).toBe(false);
    expect(sentimentBatchInputSchema.safeParse({ comments: [comment(1), comment(1)] }).success).toBe(false);
    const parsed = sentimentBatchInputSchema.parse({ comments: [{ id: "a", text: "y".repeat(5_000) }] });
    expect(parsed.comments[0]?.text).toHaveLength(AI_INPUT_LIMITS.sentimentCommentChars);
  });
});

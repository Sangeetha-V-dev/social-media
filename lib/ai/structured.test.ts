import { describe, expect, it } from "vitest";
import { z } from "zod";

import {
  campaignOutputSchema,
  captionOutputSchema,
  hashtagsOutputSchema,
  ideasOutputSchema,
  replyOutputSchema,
  repurposeOutputSchema,
  rewriteOutputSchema,
  sentimentOutputSchema,
} from "./schemas";
import { extractJson, parseStructuredOutput, toProviderJsonSchema } from "./structured";

describe("extractJson", () => {
  it("parses a bare JSON document", () => {
    expect(extractJson('{"a":1}')).toEqual({ a: 1 });
  });

  it("parses JSON inside a code fence or with text around it", () => {
    expect(extractJson('```json\n{"a":1}\n```')).toEqual({ a: 1 });
    expect(extractJson('Here you go: {"a":1} Hope it helps.')).toEqual({ a: 1 });
  });

  it("returns undefined for empty, non-JSON and truncated text", () => {
    expect(extractJson("")).toBeUndefined();
    expect(extractJson("no json here")).toBeUndefined();
    expect(extractJson('{"captions": ["one", "tw')).toBeUndefined();
  });
});

describe("parseStructuredOutput", () => {
  const schema = captionOutputSchema(3);

  it("accepts valid output", () => {
    expect(parseStructuredOutput('{"captions":["a","b"]}', schema)).toEqual({
      ok: true,
      value: { captions: ["a", "b"] },
    });
  });

  it("drops extra keys instead of passing them on", () => {
    const result = parseStructuredOutput('{"captions":["a"],"notes":"x","__proto__":{"y":1}}', schema);
    expect(result).toEqual({ ok: true, value: { captions: ["a"] } });
  });

  it("rejects malformed and truncated JSON", () => {
    for (const text of ["{captions: [a]}", '{"captions": ["one", "tw', "I cannot help with that."]) {
      const result = parseStructuredOutput(text, schema);
      expect(result.ok).toBe(false);
    }
  });

  it("rejects wrong types, missing keys, too many items and empty strings", () => {
    for (const text of [
      '{"captions":"just one string"}',
      "{}",
      '{"captions":["a","b","c","d"]}',
      '{"captions":[""]}',
      '{"captions":[]}',
      '{"captions":[1,2]}',
    ]) {
      expect(parseStructuredOutput(text, schema).ok).toBe(false);
    }
  });

  it("reports paths and rule codes, never the offending values", () => {
    const result = parseStructuredOutput('{"captions":[42, "SECRET-USER-TEXT", ""]}', schema);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.issues.join("\n")).toContain("captions.0");
      expect(result.issues.join("\n")).not.toContain("SECRET-USER-TEXT");
      expect(result.issues.join("\n")).not.toContain("42");
    }
  });

  it("rejects oversized text", () => {
    const text = JSON.stringify({ text: "x".repeat(10_001) });
    expect(parseStructuredOutput(text, rewriteOutputSchema).ok).toBe(false);
  });
});

describe("feature output schemas", () => {
  it("requires one variant per target platform", () => {
    const schema = repurposeOutputSchema(["instagram", "threads"]);
    expect(schema.safeParse({ variants: { instagram: "a", threads: "b" } }).success).toBe(true);
    expect(schema.safeParse({ variants: { instagram: "a" } }).success).toBe(false);
    expect(schema.parse({ variants: { instagram: "a", threads: "b", x: "c" } })).toEqual({
      variants: { instagram: "a", threads: "b" },
    });
  });

  it("requires one sentiment result per comment, within the score range", () => {
    const schema = sentimentOutputSchema(2);
    const good = { sentiment: "positive", score: 0.8 };
    expect(schema.safeParse({ results: { c1: good, c2: good } }).success).toBe(true);
    expect(schema.safeParse({ results: { c1: good } }).success).toBe(false);
    expect(schema.safeParse({ results: { c1: good, c2: { sentiment: "angry", score: 0 } } }).success).toBe(false);
    expect(schema.safeParse({ results: { c1: good, c2: { sentiment: "negative", score: -1.5 } } }).success).toBe(false);
  });

  it("requires one campaign draft per slot", () => {
    const schema = campaignOutputSchema(2);
    const draft = { theme: "Launch", text: "Hello" };
    expect(schema.safeParse({ posts: { p1: draft, p2: draft } }).success).toBe(true);
    expect(schema.safeParse({ posts: { p1: draft } }).success).toBe(false);
  });

  it("validates hashtags, ideas and replies", () => {
    expect(hashtagsOutputSchema(2).safeParse({ hashtags: [{ tag: "#bread", reason: "About bread" }] }).success).toBe(true);
    expect(hashtagsOutputSchema(2).safeParse({ hashtags: [{ tag: "#bread" }] }).success).toBe(false);
    expect(ideasOutputSchema(2).safeParse({ ideas: [{ title: "T", angle: "A", format: "video" }] }).success).toBe(true);
    expect(ideasOutputSchema(2).safeParse({ ideas: [{ title: "T", angle: "A", format: "hologram" }] }).success).toBe(false);
    expect(replyOutputSchema.safeParse({ reply: "Thanks!" }).success).toBe(true);
    expect(replyOutputSchema.safeParse({ reply: "" }).success).toBe(false);
  });
});

describe("toProviderJsonSchema", () => {
  it("removes unsupported constraints and closes every object", () => {
    const schema = toProviderJsonSchema(sentimentOutputSchema(1));
    const text = JSON.stringify(schema);
    for (const keyword of ["minimum", "maximum", "minLength", "maxLength", "minItems", "maxItems", "$schema"]) {
      expect(text).not.toContain(`"${keyword}"`);
    }
    expect(schema).toMatchObject({
      type: "object",
      additionalProperties: false,
      required: ["results"],
      properties: {
        results: {
          type: "object",
          additionalProperties: false,
          properties: {
            c1: {
              type: "object",
              additionalProperties: false,
              properties: {
                sentiment: { type: "string", enum: ["positive", "neutral", "negative"] },
                score: { type: "number" },
              },
            },
          },
        },
      },
    });
  });

  it("keeps a property that happens to be named like a keyword", () => {
    const schema = toProviderJsonSchema(z.object({ pattern: z.string(), default: z.string() }));
    expect(schema).toMatchObject({ properties: { pattern: { type: "string" }, default: { type: "string" } } });
  });
});

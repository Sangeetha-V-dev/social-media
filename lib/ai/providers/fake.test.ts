import { describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { captionOutputSchema, hashtagsOutputSchema, repurposeOutputSchema, sentimentOutputSchema } from "../schemas";
import { FAKE_MODELS, FAKE_OUTPUT_MARKER, FAKE_TOKEN_PREFIX, createFakeProvider } from "./fake";

const base = { system: "system", prompt: "prompt A", maxOutputTokens: 100 };

describe("fake provider", () => {
  it("is deterministic: the same input gives the same output", async () => {
    const schema = captionOutputSchema(3);
    const first = await createFakeProvider().generateObject({ ...base, schema });
    const second = await createFakeProvider().generateObject({ ...base, schema });
    expect(second).toEqual(first);
    expect(await createFakeProvider().generateText(base)).toEqual(await createFakeProvider().generateText(base));
  });

  it("gives different output for a different prompt", async () => {
    const schema = captionOutputSchema(3);
    const provider = createFakeProvider();
    const first = await provider.generateObject({ ...base, schema });
    const second = await provider.generateObject({ ...base, prompt: "prompt B", schema });
    expect(second.object).not.toEqual(first.object);
  });

  it("labels every string as fake", async () => {
    const provider = createFakeProvider();
    const text = await provider.generateText(base);
    expect(text.text).toContain(FAKE_OUTPUT_MARKER);
    expect(text.text).toContain("not written by a model");

    const captions = await provider.generateObject({ ...base, schema: captionOutputSchema(3) });
    expect(captions.object.captions).toHaveLength(3);
    for (const caption of captions.object.captions) expect(caption).toContain(FAKE_OUTPUT_MARKER);

    const hashtags = await provider.generateObject({ ...base, schema: hashtagsOutputSchema(4) });
    expect(hashtags.object.hashtags).toHaveLength(4);
    for (const item of hashtags.object.hashtags) {
      expect(item.tag.startsWith(FAKE_TOKEN_PREFIX)).toBe(true);
      expect(item.tag).toMatch(/^\w+$/);
      expect(item.reason).toContain(FAKE_OUTPUT_MARKER);
    }
  });

  it("identifies itself with fake provider and model names", async () => {
    const provider = createFakeProvider();
    expect(provider.name).toBe("fake");
    expect(provider.modelFor("fast")).toBe("fake-fast");
    const result = await provider.generateText({ ...base, tier: "fast" });
    expect(result).toMatchObject({ provider: "fake", model: FAKE_MODELS.fast, finishReason: "stop", requestId: null });
    expect((await provider.generateText(base)).model).toBe("fake-default");
  });

  it("fills keyed objects, enums and number ranges validly", async () => {
    const provider = createFakeProvider();
    const repurposed = await provider.generateObject({ ...base, schema: repurposeOutputSchema(["instagram", "x"]) });
    expect(Object.keys(repurposed.object.variants)).toEqual(["instagram", "x"]);

    const sentiment = await provider.generateObject({ ...base, schema: sentimentOutputSchema(3) });
    expect(Object.keys(sentiment.object.results)).toEqual(["c1", "c2", "c3"]);
    for (const result of Object.values(sentiment.object.results)) {
      expect(["positive", "neutral", "negative"]).toContain(result.sentiment);
      expect(result.score).toBeGreaterThanOrEqual(-1);
      expect(result.score).toBeLessThanOrEqual(1);
    }
  });

  it("respects string length limits", async () => {
    const schema = z.object({ short: z.string().max(10) });
    const result = await createFakeProvider().generateObject({ ...base, schema });
    expect(result.object.short).toHaveLength(10);
  });

  it("fails with a typed error for a schema it cannot satisfy", async () => {
    const schema = z.object({ email: z.email() });
    await expect(createFakeProvider().generateObject({ ...base, schema })).rejects.toMatchObject({
      code: "invalid_output",
    });
  });

  it("never touches the network", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const provider = createFakeProvider();
    await provider.generateText(base);
    await provider.generateObject({ ...base, schema: captionOutputSchema(2) });
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

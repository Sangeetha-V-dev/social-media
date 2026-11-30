// @vitest-environment node
import { describe, expect, it, vi } from "vitest";

import {
  buildPublishInput,
  PUBLISH_MEDIA_URL_TTL_SECONDS,
  PublishInputError,
  selectVariantMedia,
  summarizePublishInput,
  type PublishAssetRow,
  type PublishMediaRow,
} from "./publish-input";

const VARIANT = "eeeeeeee-0000-4000-8000-000000000201";
const OTHER_VARIANT = "eeeeeeee-0000-4000-8000-000000000202";
const KEY = "22222222-0000-4000-8000-000000000001";

function asset(name: string, overrides: Partial<PublishAssetRow> = {}): PublishAssetRow {
  return {
    bucket: "media",
    storagePath: `ws/${name}.jpg`,
    mimeType: "image/jpeg",
    kind: "image",
    sizeBytes: 2048,
    width: 1080,
    height: 1350,
    durationMs: null,
    altText: `${name} (library)`,
    status: "ready",
    deletedAt: null,
    ...overrides,
  };
}

function media(name: string, position: number, postVariantId: string | null = null, overrides: Partial<PublishMediaRow> = {}): PublishMediaRow {
  return { postVariantId, position, altText: null, asset: asset(name), ...overrides };
}

const signUrl = vi.fn(async (bucket: string, path: string) => `https://storage.example/${bucket}/${path}?token=signed`);

function build(overrides: Partial<Parameters<typeof buildPublishInput>[0]> = {}) {
  return buildPublishInput({
    variant: { id: VARIANT, content: null, platformOptions: {} },
    post: { content: "Shared text", linkUrl: null },
    media: [],
    idempotencyKey: KEY,
    signUrl,
    ...overrides,
  });
}

describe("buildPublishInput", () => {
  it("uses the shared text when the variant has none, and the variant's own text when it has", async () => {
    expect((await build()).text).toBe("Shared text");
    expect((await build({ variant: { id: VARIANT, content: "Own text", platformOptions: {} } })).text).toBe("Own text");
    // An empty own text is a choice ("publish without text"), not "missing".
    expect((await build({ variant: { id: VARIANT, content: "", platformOptions: {} } })).text).toBe("");
  });

  it("passes the link, the options and the job's idempotency key through unchanged", async () => {
    const input = await build({
      post: { content: "x", linkUrl: "https://example.com/a" },
      variant: { id: VARIANT, content: null, platformOptions: { title: "Hello", privacy: "public" } },
    });
    expect(input).toMatchObject({
      linkUrl: "https://example.com/a",
      options: { title: "Hello", privacy: "public" },
      idempotencyKey: KEY,
      media: [],
    });
  });

  it("gives the same idempotency key for every attempt of a job", async () => {
    const first = await build();
    const second = await build();
    expect(first.idempotencyKey).toBe(second.idempotencyKey);
  });

  it.each([null, "text", 42, ["a"]])("treats options that are not an object (%j) as no options", async (platformOptions) => {
    expect((await build({ variant: { id: VARIANT, content: null, platformOptions } })).options).toEqual({});
  });

  it("orders media: files of every variant first, then this variant's own, each by position; other variants are left out", async () => {
    const rows = [
      media("own-2", 1, VARIANT),
      media("shared-2", 1),
      media("other", 0, OTHER_VARIANT),
      media("own-1", 0, VARIANT),
      media("shared-1", 0),
    ];
    expect(selectVariantMedia(rows, VARIANT).map((row) => row.asset?.storagePath)).toEqual([
      "ws/shared-1.jpg",
      "ws/shared-2.jpg",
      "ws/own-1.jpg",
      "ws/own-2.jpg",
    ]);
    const input = await build({ media: rows });
    expect(input.media.map((item) => item.url)).toEqual([
      "https://storage.example/media/ws/shared-1.jpg?token=signed",
      "https://storage.example/media/ws/shared-2.jpg?token=signed",
      "https://storage.example/media/ws/own-1.jpg?token=signed",
      "https://storage.example/media/ws/own-2.jpg?token=signed",
    ]);
  });

  it("signs a fresh URL for every file on every call", async () => {
    signUrl.mockClear();
    const rows = [media("a", 0), media("b", 1)];
    await build({ media: rows });
    await build({ media: rows });
    expect(signUrl).toHaveBeenCalledTimes(4);
    expect(signUrl).toHaveBeenCalledWith("media", "ws/a.jpg", PUBLISH_MEDIA_URL_TTL_SECONDS);
  });

  it("copies the file facts and prefers the alt text of this use over the library's", async () => {
    const input = await build({
      media: [
        media("a", 0, null, { altText: "A cake on a table" }),
        media("b", 1, null, { asset: asset("b", { kind: "video", mimeType: "video/mp4", durationMs: 9000, width: null, height: null }) }),
        media("c", 2, null, { asset: asset("c", { kind: "sticker", altText: null }) }),
      ],
    });
    expect(input.media[0]).toMatchObject({ kind: "image", mimeType: "image/jpeg", sizeBytes: 2048, width: 1080, height: 1350, altText: "A cake on a table" });
    expect(input.media[1]).toMatchObject({ kind: "video", durationMs: 9000, altText: "b (library)" });
    // An unknown kind is not passed on as if it were known.
    expect(input.media[2]).toMatchObject({ kind: "document", altText: null });
  });

  it.each([
    ["an asset row that is gone", { asset: null }, "media_missing", "validation"],
    ["a soft-deleted asset", { asset: asset("x", { deletedAt: "2026-11-01T00:00:00Z" }) }, "media_missing", "validation"],
    ["an upload that never finished", { asset: asset("x", { status: "uploading" }) }, "media_not_ready", "validation"],
  ] as const)("refuses %s without signing anything", async (_name, overrides, code, category) => {
    signUrl.mockClear();
    const error = await build({ media: [media("x", 0, null, overrides)] }).catch((reason: unknown) => reason);
    expect(error).toBeInstanceOf(PublishInputError);
    expect(error).toMatchObject({ code, category });
    expect(signUrl).not.toHaveBeenCalled();
  });

  it("reports a URL that could not be signed as a retryable media problem", async () => {
    const error = await build({ media: [media("x", 0)], signUrl: async () => null }).catch((reason: unknown) => reason);
    expect(error).toMatchObject({ name: "PublishInputError", code: "media_url_unavailable", category: "media" });
  });
});

describe("summarizePublishInput", () => {
  it("keeps sizes and counts, never the text, the link or a URL", async () => {
    const input = await build({
      post: { content: "Secret launch text", linkUrl: "https://example.com/private" },
      variant: { id: VARIANT, content: null, platformOptions: { title: "Launch", privacy: "public" } },
      media: [media("a", 0)],
    });
    const summary = summarizePublishInput(input);
    expect(summary).toEqual({ text_length: 18, has_link: true, media_count: 1, media_kinds: ["image"], option_keys: ["privacy", "title"] });
    const text = JSON.stringify(summary);
    expect(text).not.toContain("Secret");
    expect(text).not.toContain("token=");
    expect(text).not.toContain("example.com");
  });

  it("counts characters, not UTF-16 units", async () => {
    const input = await build({ post: { content: "Hi 👋🏽", linkUrl: null } });
    expect(summarizePublishInput(input).text_length).toBe(5);
  });
});

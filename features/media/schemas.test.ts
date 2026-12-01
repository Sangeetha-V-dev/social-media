// @vitest-environment node
import { describe, expect, it } from "vitest";

import { decodeCursor, encodeCursor } from "./cursor";
import {
  completeUploadSchema,
  createUploadSchema,
  deleteMediaAssetSchema,
  mediaFiltersSchema,
  updateMediaAssetSchema,
} from "./schemas";

const ASSET = "cccccccc-0000-4000-8000-000000000009";
const upload = { workspaceSlug: "acme", fileName: "photo.jpg", mimeType: "image/jpeg", sizeBytes: 1024 };

describe("createUploadSchema", () => {
  it("accepts an allowed file", () => {
    expect(createUploadSchema.safeParse(upload).success).toBe(true);
  });

  it("refuses a type the bucket does not allow, on the mimeType field", () => {
    const result = createUploadSchema.safeParse({ ...upload, mimeType: "image/svg+xml" });
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.path).toEqual(["mimeType"]);
  });

  it("refuses an empty file, a file over 500 MB and a fractional size", () => {
    expect(createUploadSchema.safeParse({ ...upload, sizeBytes: 0 }).success).toBe(false);
    expect(createUploadSchema.safeParse({ ...upload, sizeBytes: 524_288_001 }).success).toBe(false);
    expect(createUploadSchema.safeParse({ ...upload, sizeBytes: 10.5 }).success).toBe(false);
  });

  it("refuses path separators and control characters in the file name", () => {
    expect(createUploadSchema.safeParse({ ...upload, fileName: "a/b.jpg" }).success).toBe(false);
    expect(createUploadSchema.safeParse({ ...upload, fileName: "a\\b.jpg" }).success).toBe(false);
    expect(createUploadSchema.safeParse({ ...upload, fileName: "a\u0000b.jpg" }).success).toBe(false);
    expect(createUploadSchema.safeParse({ ...upload, fileName: "   " }).success).toBe(false);
  });
});

describe("completeUploadSchema", () => {
  it("takes no size or type from the browser", () => {
    const parsed = completeUploadSchema.parse({
      workspaceSlug: "acme",
      assetId: ASSET,
      width: 800,
      height: 600,
      sizeBytes: 1,
      mimeType: "image/png",
    });
    expect(parsed).not.toHaveProperty("sizeBytes");
    expect(parsed).not.toHaveProperty("mimeType");
  });

  it("refuses impossible measurements and a malformed id", () => {
    expect(completeUploadSchema.safeParse({ workspaceSlug: "acme", assetId: ASSET, width: -1 }).success).toBe(false);
    expect(completeUploadSchema.safeParse({ workspaceSlug: "acme", assetId: "1" }).success).toBe(false);
  });
});

describe("updateMediaAssetSchema", () => {
  it("normalises folder and tags", () => {
    const parsed = updateMediaAssetSchema.parse({
      workspaceSlug: "acme",
      assetId: ASSET,
      altText: "  A red bicycle  ",
      folder: "Campaigns//Spring",
      tags: ["Spring", " spring", "#Sale", ""],
    });
    expect(parsed).toMatchObject({ altText: "A red bicycle", folder: "/Campaigns/Spring", tags: ["spring", "sale"] });
  });

  it("refuses alt text over 1,000 characters and more than 20 tags", () => {
    const base = { workspaceSlug: "acme", assetId: ASSET };
    expect(updateMediaAssetSchema.safeParse({ ...base, altText: "x".repeat(1001) }).success).toBe(false);
    expect(
      updateMediaAssetSchema.safeParse({ ...base, tags: Array.from({ length: 21 }, (_, index) => `tag${index}`) }).success,
    ).toBe(false);
  });
});

describe("deleteMediaAssetSchema", () => {
  it("needs between 1 and 50 valid ids", () => {
    expect(deleteMediaAssetSchema.safeParse({ workspaceSlug: "acme", assetIds: [] }).success).toBe(false);
    expect(deleteMediaAssetSchema.safeParse({ workspaceSlug: "acme", assetIds: ["nope"] }).success).toBe(false);
    expect(deleteMediaAssetSchema.safeParse({ workspaceSlug: "acme", assetIds: [ASSET] }).success).toBe(true);
    expect(
      deleteMediaAssetSchema.safeParse({ workspaceSlug: "acme", assetIds: Array.from({ length: 51 }, () => ASSET) }).success,
    ).toBe(false);
  });
});

describe("mediaFiltersSchema", () => {
  it("drops unknown values instead of failing the page", () => {
    expect(mediaFiltersSchema.parse({ kind: "audio", search: " cat ", tag: "Spring", folder: "x" })).toEqual({
      kind: undefined,
      search: "cat",
      tag: "spring",
      folder: "/x",
    });
  });
});

describe("cursor", () => {
  const cursor = { createdAt: "2026-11-30T10:15:30.123456+00:00", id: ASSET };

  it("round-trips", () => {
    const encoded = encodeCursor(cursor);
    expect(encoded).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(decodeCursor(encoded)).toEqual(cursor);
  });

  it("refuses anything that could change the filter it is placed in", () => {
    const forged = btoa(`2026-11-30T10:15:30Z",id.neq."x|${ASSET}`).replace(/=+$/, "");
    expect(decodeCursor(forged)).toBeNull();
    expect(decodeCursor(btoa(`2026-11-30T10:15:30Z|not-a-uuid`))).toBeNull();
    expect(decodeCursor("%%%")).toBeNull();
    expect(decodeCursor(undefined)).toBeNull();
  });
});

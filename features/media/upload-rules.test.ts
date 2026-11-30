// @vitest-environment node
import { describe, expect, it } from "vitest";

import {
  ALLOWED_MIME_TYPES,
  MAX_FILE_BYTES,
  RESUMABLE_THRESHOLD_BYTES,
  buildStoragePath,
  checkUploadCandidate,
  formatBytes,
  kindForMimeType,
  normalizeFolder,
  normalizeTags,
  storageFileName,
  uploadMethodFor,
} from "./upload-rules";

const WORKSPACE = "aaaaaaaa-0000-4000-8000-000000000001";
const ASSET = "cccccccc-0000-4000-8000-000000000009";

describe("checkUploadCandidate", () => {
  it.each([
    ["image/jpeg", "image"],
    ["image/png", "image"],
    ["image/webp", "image"],
    ["image/gif", "gif"],
    ["video/mp4", "video"],
    ["video/quicktime", "video"],
    ["video/webm", "video"],
    ["application/pdf", "document"],
  ])("accepts %s as %s", (mimeType, kind) => {
    expect(checkUploadCandidate({ mimeType, sizeBytes: 1024 })).toEqual({ ok: true, kind });
  });

  it.each(["image/svg+xml", "text/html", "application/zip", "application/x-msdownload", "", "image/bmp"])(
    "refuses the type %j",
    (mimeType) => {
      const result = checkUploadCandidate({ mimeType, sizeBytes: 1024 });
      expect(result).toMatchObject({ ok: false, reason: "type" });
    },
  );

  it("matches the bucket's list of types exactly", () => {
    // supabase/migrations/20261129100800_media.sql, bucket `media`.
    expect([...ALLOWED_MIME_TYPES].sort()).toEqual(
      [
        "application/pdf",
        "image/gif",
        "image/jpeg",
        "image/png",
        "image/webp",
        "video/mp4",
        "video/quicktime",
        "video/webm",
      ].sort(),
    );
    expect(MAX_FILE_BYTES).toBe(524_288_000);
  });

  it("ignores the case and surrounding space of the type", () => {
    expect(kindForMimeType(" IMAGE/PNG ")).toBe("image");
  });

  it("refuses an empty file", () => {
    expect(checkUploadCandidate({ mimeType: "image/png", sizeBytes: 0 })).toMatchObject({ ok: false, reason: "empty" });
    expect(checkUploadCandidate({ mimeType: "image/png", sizeBytes: Number.NaN })).toMatchObject({
      ok: false,
      reason: "empty",
    });
  });

  it("accepts a file of exactly the limit and refuses one byte more", () => {
    expect(checkUploadCandidate({ mimeType: "video/mp4", sizeBytes: MAX_FILE_BYTES })).toMatchObject({ ok: true });
    expect(checkUploadCandidate({ mimeType: "video/mp4", sizeBytes: MAX_FILE_BYTES + 1 })).toMatchObject({
      ok: false,
      reason: "too_large",
    });
  });
});

describe("uploadMethodFor", () => {
  it("uses a signed URL up to 6 MB and the resumable protocol above it", () => {
    expect(uploadMethodFor(1)).toBe("signed");
    expect(uploadMethodFor(RESUMABLE_THRESHOLD_BYTES)).toBe("signed");
    expect(uploadMethodFor(RESUMABLE_THRESHOLD_BYTES + 1)).toBe("resumable");
  });
});

describe("storage paths", () => {
  it("builds <workspace>/<asset>/<file>", () => {
    expect(buildStoragePath(WORKSPACE, ASSET, "photo.jpg")).toBe(`${WORKSPACE}/${ASSET}/photo.jpg`);
  });

  it("keeps a file name from adding path segments", () => {
    expect(storageFileName("../../etc/passwd")).toBe("etc-passwd");
    expect(storageFileName("a/b\\c.png")).toBe("a-b-c.png");
    expect(buildStoragePath(WORKSPACE, ASSET, "../x.png").split("/")).toHaveLength(3);
  });

  it("replaces spaces and non-ASCII characters, and never returns an empty name", () => {
    expect(storageFileName("Summer sale (final).png")).toBe("Summer-sale-final-.png");
    expect(storageFileName("日本語.png")).toBe("png");
    expect(storageFileName("???")).toBe("file");
  });
});

describe("normalizeFolder", () => {
  it.each([
    ["", "/"],
    ["/", "/"],
    ["Campaigns", "/Campaigns"],
    ["/Campaigns//Spring /", "/Campaigns/Spring"],
    ["../secret/./x", "/secret/x"],
  ])("%j -> %j", (input, expected) => {
    expect(normalizeFolder(input)).toBe(expected);
  });
});

describe("normalizeTags", () => {
  it("trims, lower-cases, drops # and duplicates", () => {
    expect(normalizeTags([" Spring ", "#spring", "SALE", "", "  "])).toEqual(["spring", "sale"]);
  });
});

describe("formatBytes", () => {
  it.each([
    [0, "0 B"],
    [1023, "1023 B"],
    [1536, "1.5 KB"],
    [6 * 1024 * 1024, "6.0 MB"],
    [500 * 1024 * 1024, "500 MB"],
  ])("%d -> %s", (bytes, text) => {
    expect(formatBytes(bytes)).toBe(text);
  });
});

// @vitest-environment node
import { describe, expect, it, vi } from "vitest";

import { TusUploadError, encodeTusMetadata, tusUpload } from "./tus";

const ENDPOINT = "http://127.0.0.1:54321/storage/v1/upload/resumable";
const UPLOAD_URL = `${ENDPOINT}/abc123`;

type Call = { method: string; url: string; headers: Record<string, string>; size: number };

/** A tiny in-memory TUS server. `failPatch` lets a test break one PATCH. */
function fakeServer(options: { failPatch?: (attempt: number) => "network" | number | null } = {}) {
  const calls: Call[] = [];
  let stored = 0;
  let patches = 0;

  const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    const headers = Object.fromEntries(new Headers(init?.headers).entries());
    const body = init?.body instanceof Blob ? init.body : null;
    calls.push({ method, url, headers, size: body?.size ?? 0 });

    if (method === "POST") {
      return new Response(null, { status: 201, headers: { Location: "/storage/v1/upload/resumable/abc123" } });
    }
    if (method === "HEAD") {
      return new Response(null, { status: 200, headers: { "Upload-Offset": String(stored) } });
    }
    patches += 1;
    const failure = options.failPatch?.(patches) ?? null;
    if (failure === "network") throw new TypeError("Failed to fetch");
    if (typeof failure === "number") return new Response(null, { status: failure });
    if (Number(headers["upload-offset"]) !== stored) return new Response(null, { status: 409 });
    stored += body?.size ?? 0;
    return new Response(null, { status: 204, headers: { "Upload-Offset": String(stored) } });
  });

  return { calls, fetchImpl: fetchImpl as unknown as typeof fetch, stored: () => stored };
}

const base = {
  endpoint: ENDPOINT,
  headers: { Authorization: "Bearer test-token", apikey: "sb_publishable_test" },
  metadata: { bucketName: "media", objectName: "ws/asset/video.mp4", contentType: "video/mp4", cacheControl: "3600" },
  chunkSize: 4,
  retryDelayMs: 0,
};

describe("encodeTusMetadata", () => {
  it("writes key and base64 value pairs", () => {
    expect(encodeTusMetadata({ bucketName: "media", objectName: "a/b.png" })).toBe(
      `bucketName ${btoa("media")},objectName ${btoa("a/b.png")}`,
    );
  });
});

describe("tusUpload", () => {
  it("creates the upload, then sends the file in chunks from the right offsets", async () => {
    const server = fakeServer();
    const progress: number[] = [];
    await tusUpload({
      ...base,
      file: new Blob(["0123456789"]),
      fetchImpl: server.fetchImpl,
      onProgress: (uploaded) => progress.push(uploaded),
    });

    const [create, ...patches] = server.calls;
    expect(create).toMatchObject({ method: "POST", url: ENDPOINT });
    expect(create?.headers).toMatchObject({
      "tus-resumable": "1.0.0",
      "upload-length": "10",
      authorization: "Bearer test-token",
      apikey: "sb_publishable_test",
    });
    expect(create?.headers["upload-metadata"]).toContain(`objectName ${btoa("ws/asset/video.mp4")}`);

    expect(patches.map((call) => [call.method, call.url, call.headers["upload-offset"], call.size])).toEqual([
      ["PATCH", UPLOAD_URL, "0", 4],
      ["PATCH", UPLOAD_URL, "4", 4],
      ["PATCH", UPLOAD_URL, "8", 2],
    ]);
    expect(patches[0]?.headers["content-type"]).toBe("application/offset+octet-stream");
    expect(server.stored()).toBe(10);
    expect(progress).toEqual([0, 4, 8, 10]);
  });

  it("resumes from the server's offset after a dropped connection", async () => {
    const server = fakeServer({ failPatch: (attempt) => (attempt === 2 ? "network" : null) });
    await tusUpload({ ...base, file: new Blob(["0123456789"]), fetchImpl: server.fetchImpl });

    expect(server.stored()).toBe(10);
    expect(server.calls.map((call) => call.method)).toEqual(["POST", "PATCH", "PATCH", "HEAD", "PATCH", "PATCH"]);
    // The chunk that failed is sent again from offset 4, not from the start.
    expect(server.calls[4]?.headers["upload-offset"]).toBe("4");
  });

  it("retries a server error and gives up after the retry limit", async () => {
    const server = fakeServer({ failPatch: () => 503 });
    await expect(
      tusUpload({ ...base, file: new Blob(["0123456789"]), fetchImpl: server.fetchImpl, maxRetries: 2 }),
    ).rejects.toBeInstanceOf(TusUploadError);
    expect(server.calls.filter((call) => call.method === "PATCH")).toHaveLength(3);
    expect(server.stored()).toBe(0);
  });

  it("does not retry when the server refuses the file", async () => {
    const server = fakeServer({ failPatch: () => 413 });
    await expect(tusUpload({ ...base, file: new Blob(["0123456789"]), fetchImpl: server.fetchImpl })).rejects.toMatchObject({
      status: 413,
    });
    expect(server.calls.filter((call) => call.method === "PATCH")).toHaveLength(1);
  });

  it("fails when the upload cannot be created", async () => {
    const fetchImpl = vi.fn(async () => new Response(null, { status: 403 })) as unknown as typeof fetch;
    await expect(tusUpload({ ...base, file: new Blob(["x"]), fetchImpl })).rejects.toMatchObject({ status: 403 });
  });

  it("stops when aborted", async () => {
    const controller = new AbortController();
    const server = fakeServer();
    const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === "PATCH") {
        controller.abort();
        throw new DOMException("Aborted", "AbortError");
      }
      return server.fetchImpl(input, init);
    }) as unknown as typeof fetch;

    await expect(
      tusUpload({ ...base, file: new Blob(["0123456789"]), fetchImpl, signal: controller.signal }),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(server.stored()).toBe(0);
  });
});

// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  authorizeAction: vi.fn(),
  requireWorkspace: vi.fn(),
  logActivity: vi.fn(),
  rateLimit: vi.fn(),
  assertWithinLimit: vi.fn(),
  getLimitUsage: vi.fn(),
  adjustStorageUsage: vi.fn(),
  removeStoredObject: vi.fn(),
  finalizeUpload: vi.fn(),
  markUploadFailed: vi.fn(),
  revalidatePath: vi.fn(),
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

vi.mock("next/cache", () => ({ revalidatePath: mocks.revalidatePath }));
vi.mock("@/lib/dal/workspace", () => ({
  authorizeAction: mocks.authorizeAction,
  requireWorkspace: mocks.requireWorkspace,
}));
vi.mock("@/lib/audit/log", () => ({ logActivity: mocks.logActivity }));
vi.mock("@/lib/security/rate-limit", () => ({ rateLimit: mocks.rateLimit }));
vi.mock("@/features/billing/limits", () => ({
  assertWithinLimit: mocks.assertWithinLimit,
  getLimitUsage: mocks.getLimitUsage,
}));
vi.mock("@/lib/logger", () => ({ logger: mocks.logger }));
vi.mock("./worker", () => ({
  adjustStorageUsage: mocks.adjustStorageUsage,
  removeStoredObject: mocks.removeStoredObject,
  finalizeUpload: mocks.finalizeUpload,
  markUploadFailed: mocks.markUploadFailed,
}));

import {
  authorizeWith,
  fakeContext,
  fakeSupabase,
  TEST_IDS,
  type AuthState,
  type FakeResult,
  type FakeSupabase,
} from "@/features/workspaces/test-support";
import type { Role } from "@/lib/dal/permissions";

import {
  completeUploadAction,
  createUploadAction,
  deleteMediaAssetAction,
  listMediaPickerAction,
  updateMediaAssetAction,
} from "./actions";

const ASSET = "cccccccc-0000-4000-8000-000000000009";
const OTHER_ASSET = "cccccccc-0000-4000-8000-00000000000a";
const POST = "dddddddd-0000-4000-8000-000000000103";
const PATH = `${TEST_IDS.workspace}/${ASSET}/photo.jpg`;

const state: AuthState = { signedIn: true, ctx: null };

type FakeStorage = {
  createSignedUploadUrl: ReturnType<typeof vi.fn>;
  info: ReturnType<typeof vi.fn>;
  createSignedUrls: ReturnType<typeof vi.fn>;
};

function withStorage(supabase: FakeSupabase, overrides: Partial<FakeStorage> = {}): FakeStorage {
  const storage: FakeStorage = {
    createSignedUploadUrl: vi.fn(async (path: string) => ({
      data: { signedUrl: `http://storage.test/${path}?token=t`, token: "signed-token", path },
      error: null,
    })),
    info: vi.fn(async () => ({ data: { size: 2048, contentType: "image/jpeg" }, error: null })),
    createSignedUrls: vi.fn(async (paths: string[]) => ({
      data: paths.map((path) => ({ path, signedUrl: `http://storage.test/${path}?sig=1`, error: null })),
      error: null,
    })),
    ...overrides,
  };
  Object.assign(supabase.client, { storage: { from: vi.fn(() => storage) } });
  return storage;
}

function actAs(role: Role, supabase: FakeSupabase) {
  state.signedIn = true;
  state.ctx = fakeContext(role, supabase.client);
}

function signOut() {
  state.signedIn = false;
  state.ctx = null;
}

function assetRow(overrides: Record<string, unknown> = {}) {
  return {
    id: ASSET,
    workspace_id: TEST_IDS.workspace,
    uploaded_by: TEST_IDS.user,
    bucket: "media",
    storage_path: PATH,
    file_name: "photo.jpg",
    mime_type: "image/jpeg",
    kind: "image",
    size_bytes: 1024,
    width: null,
    height: null,
    duration_ms: null,
    alt_text: null,
    folder: "/",
    tags: [],
    status: "uploading",
    created_at: "2026-11-30T10:00:00.000000+00:00",
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  state.signedIn = true;
  state.ctx = null;
  mocks.authorizeAction.mockImplementation(authorizeWith(state));
  mocks.logActivity.mockResolvedValue(true);
  mocks.rateLimit.mockResolvedValue({ allowed: true, retryAfterSeconds: 0 });
  mocks.assertWithinLimit.mockResolvedValue({ ok: true, metric: "storage_bytes", limit: null, used: 0, planName: "Pro" });
  mocks.adjustStorageUsage.mockResolvedValue(true);
  mocks.removeStoredObject.mockResolvedValue(true);
  mocks.finalizeUpload.mockResolvedValue({ status: "not_uploading" });
  mocks.markUploadFailed.mockResolvedValue(true);
});

describe("createUploadAction", () => {
  const input = { workspaceSlug: "acme", fileName: "photo.jpg", mimeType: "image/jpeg", sizeBytes: 1024 };

  it("refuses a signed-out caller", async () => {
    signOut();
    expect(await createUploadAction(input)).toMatchObject({ ok: false, error: { code: "UNAUTHENTICATED" } });
    expect(mocks.rateLimit).not.toHaveBeenCalled();
  });

  it("answers NOT_FOUND for a workspace the caller is not a member of", async () => {
    actAs("owner", fakeSupabase());
    expect(await createUploadAction({ ...input, workspaceSlug: "globex" })).toMatchObject({
      ok: false,
      error: { code: "NOT_FOUND" },
    });
  });

  it("refuses a viewer", async () => {
    const supabase = fakeSupabase();
    actAs("viewer", supabase);
    expect(await createUploadAction(input)).toMatchObject({ ok: false, error: { code: "FORBIDDEN" } });
    expect(supabase.from).not.toHaveBeenCalled();
  });

  it.each([
    ["a type the bucket does not allow", { mimeType: "image/svg+xml" }],
    ["an executable", { fileName: "run.exe", mimeType: "application/x-msdownload" }],
    ["an empty file", { sizeBytes: 0 }],
    ["a file over 500 MB", { sizeBytes: 524_288_001 }],
    ["a file name with a path", { fileName: "../../secret.jpg" }],
  ])("refuses %s before touching the database", async (_label, change) => {
    const supabase = fakeSupabase();
    withStorage(supabase);
    actAs("editor", supabase);
    expect(await createUploadAction({ ...input, ...change })).toMatchObject({ ok: false, error: { code: "VALIDATION" } });
    expect(supabase.from).not.toHaveBeenCalled();
    expect(mocks.assertWithinLimit).not.toHaveBeenCalled();
  });

  it("stops when the rate limit is reached", async () => {
    mocks.rateLimit.mockResolvedValue({ allowed: false, retryAfterSeconds: 12 });
    const supabase = fakeSupabase();
    actAs("editor", supabase);
    expect(await createUploadAction(input)).toMatchObject({
      ok: false,
      error: { code: "RATE_LIMITED", retryAfterSeconds: 12 },
    });
    expect(supabase.from).not.toHaveBeenCalled();
  });

  it("checks the plan's storage limit with the file size and stops when it is reached", async () => {
    mocks.assertWithinLimit.mockResolvedValue({
      ok: false,
      error: { code: "LIMIT_REACHED", message: "The Free plan allows 500 MB of storage." },
    });
    const supabase = fakeSupabase();
    actAs("contributor", supabase);
    expect(await createUploadAction(input)).toMatchObject({ ok: false, error: { code: "LIMIT_REACHED" } });
    expect(mocks.assertWithinLimit).toHaveBeenCalledWith(expect.anything(), "storage_bytes", 1024);
    expect(supabase.from).not.toHaveBeenCalled();
  });

  it("reserves a row in the workspace folder and returns a signed upload token for a small file", async () => {
    const supabase = fakeSupabase({ media_assets: {} });
    const storage = withStorage(supabase);
    actAs("contributor", supabase);

    const result = await createUploadAction(input);
    expect(result).toMatchObject({ ok: true, data: { bucket: "media", method: "signed", signedUploadToken: "signed-token" } });
    if (!result.ok) return;

    expect(result.data.path).toBe(`${TEST_IDS.workspace}/${result.data.assetId}/photo.jpg`);
    const inserted = supabase.queriesFor("media_assets")[0]?.argsOf("insert")?.[0];
    expect(inserted).toMatchObject({
      id: result.data.assetId,
      workspace_id: TEST_IDS.workspace,
      uploaded_by: TEST_IDS.user,
      storage_path: result.data.path,
      kind: "image",
      size_bytes: 1024,
      folder: "/",
    });
    // The row is created as "uploading" by the database default: the action cannot mark it ready.
    expect(inserted).not.toHaveProperty("status");
    expect(storage.createSignedUploadUrl).toHaveBeenCalledWith(result.data.path);
  });

  it("uses the resumable protocol, without a signed token, above 6 MB", async () => {
    const supabase = fakeSupabase({ media_assets: {} });
    const storage = withStorage(supabase);
    actAs("editor", supabase);

    const result = await createUploadAction({ ...input, fileName: "clip.mp4", mimeType: "video/mp4", sizeBytes: 7 * 1024 * 1024 });
    expect(result).toMatchObject({ ok: true, data: { method: "resumable", signedUploadToken: null } });
    expect(storage.createSignedUploadUrl).not.toHaveBeenCalled();
  });
});

describe("completeUploadAction", () => {
  const input = { workspaceSlug: "acme", assetId: ASSET, width: 800, height: 600 };

  it("refuses a signed-out caller, a viewer and a malformed id", async () => {
    signOut();
    expect(await completeUploadAction(input)).toMatchObject({ ok: false, error: { code: "UNAUTHENTICATED" } });

    actAs("viewer", fakeSupabase());
    expect(await completeUploadAction(input)).toMatchObject({ ok: false, error: { code: "FORBIDDEN" } });

    const supabase = fakeSupabase();
    actAs("editor", supabase);
    expect(await completeUploadAction({ ...input, assetId: "not-an-id" })).toMatchObject({
      ok: false,
      error: { code: "VALIDATION" },
    });
    expect(supabase.from).not.toHaveBeenCalled();
  });

  it("answers NOT_FOUND for an asset outside the workspace", async () => {
    const supabase = fakeSupabase({ media_assets: { data: null } });
    withStorage(supabase);
    actAs("editor", supabase);
    expect(await completeUploadAction(input)).toMatchObject({ ok: false, error: { code: "NOT_FOUND" } });
    expect(supabase.queriesFor("media_assets")[0]?.has("eq", "workspace_id", TEST_IDS.workspace)).toBe(true);
  });

  it("does not let a contributor finish someone else's upload", async () => {
    const supabase = fakeSupabase({ media_assets: { data: assetRow({ uploaded_by: TEST_IDS.otherUser }) } });
    const storage = withStorage(supabase);
    actAs("contributor", supabase);
    expect(await completeUploadAction(input)).toMatchObject({ ok: false, error: { code: "FORBIDDEN" } });
    expect(storage.info).not.toHaveBeenCalled();
  });

  it("stores the size and type that Storage reports, not what the browser claimed", async () => {
    const supabase = fakeSupabase({
      media_assets: [{ data: assetRow({ size_bytes: 10, mime_type: "image/jpeg" }) }],
    });
    const storage = withStorage(supabase, {
      info: vi.fn(async () => ({ data: { size: 2048, contentType: "image/png" }, error: null })),
    });
    mocks.finalizeUpload.mockResolvedValue({
      status: "finalized",
      row: assetRow({ size_bytes: 2048, mime_type: "image/png", status: "ready", width: 800, height: 600 }),
    });
    actAs("contributor", supabase);

    const result = await completeUploadAction(input);
    expect(result).toMatchObject({ ok: true, data: { id: ASSET, status: "ready", sizeBytes: 2048, mimeType: "image/png" } });

    expect(storage.info).toHaveBeenCalledWith(PATH);
    // The row is finalised by the worker (secret key), with the workspace of the membership:
    // a user session has no update grant on status, size, type or kind.
    expect(mocks.finalizeUpload).toHaveBeenCalledWith(TEST_IDS.workspace, ASSET, {
      sizeBytes: 2048,
      mimeType: "image/png",
      kind: "image",
      width: 800,
      height: 600,
      durationMs: null,
    });
    expect(supabase.queriesFor("media_assets").some((query) => query.argsOf("update") !== undefined)).toBe(false);
    expect(mocks.assertWithinLimit).toHaveBeenCalledWith(expect.anything(), "storage_bytes", 2048);
    expect(mocks.adjustStorageUsage).toHaveBeenCalledWith(TEST_IDS.workspace, 2048);
    expect(mocks.logActivity).toHaveBeenCalledWith(
      expect.anything(),
      "media.uploaded",
      { type: "media_asset", id: ASSET },
      expect.objectContaining({ size_bytes: 2048, mime_type: "image/png" }),
    );
  });

  it("removes a file whose real type is not allowed and marks the row failed", async () => {
    const supabase = fakeSupabase({ media_assets: [{ data: assetRow() }, {}] });
    withStorage(supabase, {
      info: vi.fn(async () => ({ data: { size: 2048, contentType: "text/html" }, error: null })),
    });
    actAs("editor", supabase);

    expect(await completeUploadAction(input)).toMatchObject({ ok: false, error: { code: "VALIDATION" } });
    expect(mocks.removeStoredObject).toHaveBeenCalledWith(TEST_IDS.workspace, PATH);
    expect(mocks.markUploadFailed).toHaveBeenCalledWith(TEST_IDS.workspace, ASSET);
    expect(mocks.finalizeUpload).not.toHaveBeenCalled();
    expect(mocks.adjustStorageUsage).not.toHaveBeenCalled();
    expect(mocks.logActivity).not.toHaveBeenCalled();
  });

  it("removes a file that turns out to be over the plan's storage limit", async () => {
    mocks.assertWithinLimit.mockResolvedValue({ ok: false, error: { code: "LIMIT_REACHED", message: "Storage is full." } });
    const supabase = fakeSupabase({ media_assets: [{ data: assetRow() }, {}] });
    withStorage(supabase);
    actAs("editor", supabase);

    expect(await completeUploadAction(input)).toMatchObject({ ok: false, error: { code: "LIMIT_REACHED" } });
    expect(mocks.removeStoredObject).toHaveBeenCalledWith(TEST_IDS.workspace, PATH);
    expect(mocks.adjustStorageUsage).not.toHaveBeenCalled();
  });

  it("does not count the size twice when another request finished the upload first", async () => {
    const supabase = fakeSupabase({
      media_assets: [{ data: assetRow() }, { data: assetRow({ status: "ready", size_bytes: 2048 }) }],
    });
    withStorage(supabase);
    mocks.finalizeUpload.mockResolvedValue({ status: "not_uploading" });
    actAs("editor", supabase);

    expect(await completeUploadAction(input)).toMatchObject({ ok: true, data: { id: ASSET, status: "ready" } });
    expect(mocks.adjustStorageUsage).not.toHaveBeenCalled();
    expect(mocks.logActivity).not.toHaveBeenCalled();
  });

  it("answers INTERNAL without counting anything when the row cannot be finalised", async () => {
    const supabase = fakeSupabase({ media_assets: [{ data: assetRow() }] });
    withStorage(supabase);
    mocks.finalizeUpload.mockResolvedValue({ status: "error", code: "XX000" });
    actAs("editor", supabase);

    expect(await completeUploadAction(input)).toMatchObject({ ok: false, error: { code: "INTERNAL" } });
    expect(mocks.adjustStorageUsage).not.toHaveBeenCalled();
  });

  it("answers CONFLICT when the file never arrived", async () => {
    const supabase = fakeSupabase({ media_assets: { data: assetRow() } });
    withStorage(supabase, { info: vi.fn(async () => ({ data: null, error: { message: "Object not found" } })) });
    actAs("editor", supabase);
    expect(await completeUploadAction(input)).toMatchObject({ ok: false, error: { code: "CONFLICT" } });
    expect(mocks.adjustStorageUsage).not.toHaveBeenCalled();
  });

  it("is idempotent: a ready asset is returned without counting its size again", async () => {
    const supabase = fakeSupabase({ media_assets: { data: assetRow({ status: "ready" }) } });
    const storage = withStorage(supabase);
    actAs("editor", supabase);
    expect(await completeUploadAction(input)).toMatchObject({ ok: true, data: { id: ASSET, status: "ready" } });
    expect(storage.info).not.toHaveBeenCalled();
    expect(mocks.adjustStorageUsage).not.toHaveBeenCalled();
  });
});

describe("updateMediaAssetAction", () => {
  const input = { workspaceSlug: "acme", assetId: ASSET, altText: "A red bicycle", folder: "Campaigns", tags: ["Spring"] };

  it("refuses a signed-out caller, a viewer and invalid input", async () => {
    signOut();
    expect(await updateMediaAssetAction(input)).toMatchObject({ ok: false, error: { code: "UNAUTHENTICATED" } });

    actAs("viewer", fakeSupabase());
    expect(await updateMediaAssetAction(input)).toMatchObject({ ok: false, error: { code: "FORBIDDEN" } });

    const supabase = fakeSupabase();
    actAs("editor", supabase);
    expect(await updateMediaAssetAction({ ...input, altText: "x".repeat(1001) })).toMatchObject({
      ok: false,
      error: { code: "VALIDATION", fieldErrors: { altText: expect.any(Array) } },
    });
    expect(supabase.from).not.toHaveBeenCalled();
  });

  it("lets a contributor change only their own uploads", async () => {
    const supabase = fakeSupabase({ media_assets: { data: assetRow({ status: "ready", uploaded_by: TEST_IDS.otherUser }) } });
    withStorage(supabase);
    actAs("contributor", supabase);
    expect(await updateMediaAssetAction(input)).toMatchObject({ ok: false, error: { code: "FORBIDDEN" } });
    expect(supabase.queriesFor("media_assets")).toHaveLength(1);
  });

  it("saves normalised values inside the workspace and writes an audit entry", async () => {
    const saved = assetRow({ status: "ready", alt_text: "A red bicycle", folder: "/Campaigns", tags: ["spring"] });
    const supabase = fakeSupabase({ media_assets: [{ data: assetRow({ status: "ready" }) }, { data: saved }] });
    withStorage(supabase);
    actAs("editor", supabase);

    expect(await updateMediaAssetAction(input)).toMatchObject({
      ok: true,
      data: { altText: "A red bicycle", folder: "/Campaigns", tags: ["spring"] },
    });
    const update = supabase.queriesFor("media_assets")[1];
    expect(update?.argsOf("update")?.[0]).toEqual({ alt_text: "A red bicycle", folder: "/Campaigns", tags: ["spring"] });
    expect(update?.has("eq", "workspace_id", TEST_IDS.workspace)).toBe(true);
    expect(mocks.logActivity).toHaveBeenCalledWith(
      expect.anything(),
      "media.updated",
      { type: "media_asset", id: ASSET },
      expect.anything(),
    );
  });
});

describe("deleteMediaAssetAction", () => {
  const input = { workspaceSlug: "acme", assetIds: [ASSET] };
  const found = (rows: Array<Record<string, unknown>>): FakeResult => ({ data: rows });
  const own = { id: ASSET, uploaded_by: TEST_IDS.user, file_name: "photo.jpg", size_bytes: 1024 };

  it("refuses a signed-out caller, a viewer and invalid input", async () => {
    signOut();
    expect(await deleteMediaAssetAction(input)).toMatchObject({ ok: false, error: { code: "UNAUTHENTICATED" } });

    actAs("viewer", fakeSupabase());
    expect(await deleteMediaAssetAction(input)).toMatchObject({ ok: false, error: { code: "FORBIDDEN" } });

    const supabase = fakeSupabase();
    actAs("editor", supabase);
    expect(await deleteMediaAssetAction({ workspaceSlug: "acme", assetIds: [] })).toMatchObject({
      ok: false,
      error: { code: "VALIDATION" },
    });
    expect(await deleteMediaAssetAction({ workspaceSlug: "acme", assetIds: ["nope"] })).toMatchObject({
      ok: false,
      error: { code: "VALIDATION" },
    });
    expect(supabase.from).not.toHaveBeenCalled();
  });

  it("answers NOT_FOUND when an id does not belong to the workspace", async () => {
    const supabase = fakeSupabase({ media_assets: found([]) });
    actAs("editor", supabase);
    expect(await deleteMediaAssetAction(input)).toMatchObject({ ok: false, error: { code: "NOT_FOUND" } });
    expect(supabase.queriesFor("media_assets")[0]?.has("eq", "workspace_id", TEST_IDS.workspace)).toBe(true);
  });

  it("does not let a contributor delete someone else's file", async () => {
    const supabase = fakeSupabase({ media_assets: found([{ ...own, uploaded_by: TEST_IDS.otherUser }]) });
    actAs("contributor", supabase);
    expect(await deleteMediaAssetAction(input)).toMatchObject({ ok: false, error: { code: "FORBIDDEN" } });
    expect(supabase.queriesFor("media_assets")).toHaveLength(1);
  });

  it("refuses, and deletes nothing, while a scheduled post uses the file", async () => {
    const supabase = fakeSupabase({
      media_assets: found([own, { ...own, id: OTHER_ASSET, file_name: "other.jpg" }]),
      post_media: { data: [{ post_id: POST, media_asset_id: ASSET }] },
      posts: {
        data: [
          { id: POST, title: "Product update", content: "", status: "scheduled", scheduled_at: null, created_at: "2026-11-30T00:00:00Z" },
        ],
      },
    });
    actAs("owner", supabase);

    const result = await deleteMediaAssetAction({ workspaceSlug: "acme", assetIds: [ASSET, OTHER_ASSET] });
    expect(result).toMatchObject({ ok: false, error: { code: "CONFLICT" } });
    if (!result.ok) expect(result.error.message).toContain("photo.jpg is used by a scheduled post");
    // Only the lookup ran: no update followed.
    expect(supabase.queriesFor("media_assets")).toHaveLength(1);
    expect(mocks.logActivity).not.toHaveBeenCalled();
  });

  it("soft-deletes a file that only a draft uses, and writes an audit entry", async () => {
    const supabase = fakeSupabase({
      media_assets: [found([own]), { data: [{ id: ASSET }] }],
      post_media: { data: [{ post_id: POST, media_asset_id: ASSET }] },
      posts: {
        data: [{ id: POST, title: "Draft idea", content: "", status: "draft", scheduled_at: null, created_at: "2026-11-30T00:00:00Z" }],
      },
    });
    actAs("contributor", supabase);

    expect(await deleteMediaAssetAction(input)).toEqual({ ok: true, data: undefined });
    const update = supabase.queriesFor("media_assets")[1];
    expect(update?.argsOf("update")?.[0]).toEqual({ deleted_at: expect.any(String) });
    expect(update?.argsOf("delete")).toBeUndefined();
    expect(update?.has("eq", "workspace_id", TEST_IDS.workspace)).toBe(true);
    expect(mocks.logActivity).toHaveBeenCalledWith(
      expect.anything(),
      "media.deleted",
      { type: "media_asset", id: ASSET },
      expect.objectContaining({ file_name: "photo.jpg" }),
    );
  });
});

describe("listMediaPickerAction", () => {
  it("refuses a signed-out caller and invalid input, and lets a viewer read", async () => {
    signOut();
    expect(await listMediaPickerAction({ workspaceSlug: "acme" })).toMatchObject({
      ok: false,
      error: { code: "UNAUTHENTICATED" },
    });

    const supabase = fakeSupabase({ media_assets: { data: [assetRow({ status: "ready" })] } });
    withStorage(supabase);
    actAs("viewer", supabase);
    expect(await listMediaPickerAction({ workspaceSlug: "acme", cursor: "not a cursor!" })).toMatchObject({
      ok: false,
      error: { code: "VALIDATION" },
    });

    const result = await listMediaPickerAction({ workspaceSlug: "acme" });
    expect(result).toMatchObject({ ok: true, data: { nextCursor: null } });
    if (result.ok) expect(result.data.items[0]).toMatchObject({ id: ASSET, previewUrl: expect.stringContaining(PATH) });
    expect(supabase.queriesFor("media_assets")[0]?.has("eq", "workspace_id", TEST_IDS.workspace)).toBe(true);
  });
});

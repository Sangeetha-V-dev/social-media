import { randomInt, randomUUID } from "node:crypto";

import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { tusUpload, TusUploadError } from "@/features/media/tus";
import { MEDIA_BUCKET, RESUMABLE_THRESHOLD_BYTES, buildStoragePath } from "@/features/media/upload-rules";
import { finalizeUpload, markUploadFailed } from "@/features/media/worker";
import type { AdminSupabaseClient } from "@/lib/supabase/admin";
import type { Database } from "@/types/database.types";

/**
 * Migration 18 (security hardening) against the local Supabase stack, for what only the real
 * services can show:
 *
 * - Media: a real object is uploaded BOTH ways the application uses (a signed upload URL,
 *   and the resumable TUS protocol with the user session) after the storage policy started
 *   to require a reserved `media_assets` row. Without a reservation, or into somebody
 *   else's, Storage refuses.
 * - Scheduling: parallel `schedule_post` calls cannot pass the plan's monthly limit together.
 *
 * Seeded users of the workspace `globex` sign in with the local stack's publishable key, as
 * a browser would. Everything this file creates is removed afterwards.
 */

vi.mock("@/lib/logger", () => {
  const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), child: () => logger };
  return { logger };
});

const GLOBEX_ID = "bbbbbbbb-0000-4000-8000-000000000001";
const PASSWORD = "SocialFlow-Local-1!";
const seed = String(randomInt(100_000, 999_999));

type Db = SupabaseClient<Database>;

function localEnv() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const secretKey = process.env.SUPABASE_SECRET_KEY;
  const publishableKey = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  if (!url || !secretKey || !publishableKey) throw new Error("The local Supabase environment is not set.");
  const host = new URL(url).hostname;
  if (host !== "127.0.0.1" && host !== "localhost") {
    throw new Error("Refusing to run against a Supabase URL that is not local.");
  }
  return { url, secretKey, publishableKey };
}

type Session = { db: Db; userId: string; accessToken: string };

async function signIn(email: string): Promise<Session> {
  const { url, publishableKey } = localEnv();
  const db = createClient<Database>(url, publishableKey, { auth: { persistSession: false, autoRefreshToken: false } });
  const { data, error } = await db.auth.signInWithPassword({ email, password: PASSWORD });
  if (error || !data.session || !data.user) throw new Error(`Sign-in failed for ${email}`);
  return { db, userId: data.user.id, accessToken: data.session.access_token };
}

let admin: Db;
let contributor: Session;
let editor: Session;
let viewer: Session;

const reservedIds: string[] = [];
const objectPaths: string[] = [];

/** What `createUploadAction` does with the caller's session: a row in status `uploading`. */
async function reserve(session: Session, fileName: string, mimeType: string, sizeBytes: number) {
  const id = randomUUID();
  const path = buildStoragePath(GLOBEX_ID, id, fileName);
  const { error } = await session.db.from("media_assets").insert({
    id,
    workspace_id: GLOBEX_ID,
    uploaded_by: session.userId,
    bucket: MEDIA_BUCKET,
    storage_path: path,
    file_name: fileName,
    mime_type: mimeType,
    kind: "image",
    size_bytes: sizeBytes,
  });
  if (error) throw new Error(`Reservation failed: ${error.message}`);
  reservedIds.push(id);
  objectPaths.push(path);
  return { id, path };
}

function tusOptions(session: Session, path: string, file: Blob) {
  const { url, publishableKey } = localEnv();
  return {
    endpoint: `${url}/storage/v1/upload/resumable`,
    headers: { Authorization: `Bearer ${session.accessToken}`, apikey: publishableKey, "x-upsert": "false" },
    file,
    metadata: { bucketName: MEDIA_BUCKET, objectName: path, contentType: file.type, cacheControl: "3600" },
    chunkSize: RESUMABLE_THRESHOLD_BYTES,
    maxRetries: 0,
    retryDelayMs: 1,
  };
}

async function storedObject(path: string) {
  const { data, error } = await admin.storage.from(MEDIA_BUCKET).info(path);
  return error ? null : data;
}

const png = (bytes: number) => new Blob([new Uint8Array(bytes).fill(7)], { type: "image/png" });

beforeAll(async () => {
  const { url, secretKey } = localEnv();
  admin = createClient<Database>(url, secretKey, { auth: { persistSession: false, autoRefreshToken: false } });
  [contributor, editor, viewer] = await Promise.all([
    signIn("contributor@globex.test"),
    signIn("editor@globex.test"),
    signIn("viewer@globex.test"),
  ]);
});

afterAll(async () => {
  if (!admin) return;
  if (objectPaths.length > 0) await admin.storage.from(MEDIA_BUCKET).remove(objectPaths);
  if (reservedIds.length > 0) await admin.from("media_assets").delete().eq("workspace_id", GLOBEX_ID).in("id", reservedIds);
});

describe("media: an object needs a reservation of the caller", () => {
  it("refuses a plain upload, a signed upload URL and a resumable upload for a path nobody reserved", async () => {
    const path = buildStoragePath(GLOBEX_ID, randomUUID(), `free-${seed}.png`);
    objectPaths.push(path);

    const plain = await contributor.db.storage.from(MEDIA_BUCKET).upload(path, png(64), { contentType: "image/png" });
    expect(plain.error).not.toBeNull();

    const signed = await contributor.db.storage.from(MEDIA_BUCKET).createSignedUploadUrl(path);
    expect(signed.error).not.toBeNull();

    await expect(tusUpload(tusOptions(contributor, path, png(64)))).rejects.toBeInstanceOf(TusUploadError);

    expect(await storedObject(path)).toBeNull();
  });

  it("uploads through a signed upload URL once the row is reserved (files up to 6 MB)", async () => {
    const file = png(2048);
    const { id, path } = await reserve(contributor, `signed-${seed}.png`, "image/png", file.size);

    const signed = await contributor.db.storage.from(MEDIA_BUCKET).createSignedUploadUrl(path);
    expect(signed.error).toBeNull();
    const uploaded = await contributor.db.storage
      .from(MEDIA_BUCKET)
      .uploadToSignedUrl(path, signed.data?.token ?? "", file, { contentType: "image/png" });
    expect(uploaded.error).toBeNull();

    const object = await storedObject(path);
    expect(object?.size).toBe(2048);
    expect(object?.contentType).toBe("image/png");

    // The server finalises the row with what Storage holds; the user session cannot.
    const direct = await contributor.db.from("media_assets").update({ status: "ready", size_bytes: 1 }).eq("id", id).select("id");
    expect(direct.error?.code).toBe("42501");

    const finalized = await finalizeUpload(
      GLOBEX_ID,
      id,
      { sizeBytes: object?.size ?? 0, mimeType: "image/png", kind: "image", width: 10, height: 10, durationMs: null },
      admin as unknown as AdminSupabaseClient,
    );
    expect(finalized).toMatchObject({ status: "finalized", row: { id, status: "ready", size_bytes: 2048 } });
    // A second request finds nothing left to finalise (and so counts nothing twice).
    expect(
      await finalizeUpload(
        GLOBEX_ID,
        id,
        { sizeBytes: 2048, mimeType: "image/png", kind: "image", width: null, height: null, durationMs: null },
        admin as unknown as AdminSupabaseClient,
      ),
    ).toEqual({ status: "not_uploading" });

    // The reservation is used up: the path cannot be written again.
    const again = await contributor.db.storage.from(MEDIA_BUCKET).createSignedUploadUrl(path);
    expect(again.error).not.toBeNull();
  });

  it("uploads through the resumable protocol with the user session (files above 6 MB, two chunks)", async () => {
    const file = png(RESUMABLE_THRESHOLD_BYTES + 1024);
    const { path } = await reserve(contributor, `resumable-${seed}.png`, "image/png", file.size);

    const progress: number[] = [];
    await tusUpload({ ...tusOptions(contributor, path, file), onProgress: (uploaded) => progress.push(uploaded) });

    expect(progress.at(-1)).toBe(file.size);
    const object = await storedObject(path);
    expect(object?.size).toBe(file.size);
    expect(object?.contentType).toBe("image/png");
  }, 120_000);

  it("refuses an upload into the reservation of another member, both ways", async () => {
    const { path } = await reserve(contributor, `others-${seed}.png`, "image/png", 64);

    const signed = await editor.db.storage.from(MEDIA_BUCKET).createSignedUploadUrl(path);
    expect(signed.error).not.toBeNull();
    await expect(tusUpload(tusOptions(editor, path, png(64)))).rejects.toBeInstanceOf(TusUploadError);
    const plain = await viewer.db.storage.from(MEDIA_BUCKET).upload(path, png(64), { contentType: "image/png" });
    expect(plain.error).not.toBeNull();

    expect(await storedObject(path)).toBeNull();
  });

  it("refuses an upload for a reservation that was marked failed", async () => {
    const { id, path } = await reserve(contributor, `failed-${seed}.png`, "image/png", 64);
    expect(await markUploadFailed(GLOBEX_ID, id, admin as unknown as AdminSupabaseClient)).toBe(true);

    const signed = await contributor.db.storage.from(MEDIA_BUCKET).createSignedUploadUrl(path);
    expect(signed.error).not.toBeNull();
    expect(await storedObject(path)).toBeNull();
  });

  it("a viewer cannot reserve an upload at all", async () => {
    const id = randomUUID();
    const { error } = await viewer.db.from("media_assets").insert({
      id,
      workspace_id: GLOBEX_ID,
      uploaded_by: viewer.userId,
      bucket: MEDIA_BUCKET,
      storage_path: buildStoragePath(GLOBEX_ID, id, `viewer-${seed}.png`),
      file_name: "viewer.png",
      mime_type: "image/png",
      kind: "image",
      size_bytes: 1,
    });
    expect(error?.code).toBe("42501");
  });
});

describe("schedule_post: the monthly limit under parallel calls", () => {
  const LIMIT = 3;
  const POSTS = 8;
  let planId: string;
  let workspaceId: string;
  let owner: Session;
  const postIds: string[] = [];

  beforeAll(async () => {
    owner = await signIn("owner@globex.test");

    // A plan and a workspace of this test only, so no seeded limit is changed.
    const plan = await admin
      .from("subscription_plans")
      .insert({
        code: `itest-${seed}`,
        name: `Integration ${seed}`,
        limits: { max_scheduled_posts_per_month: LIMIT, max_members: 5, max_automations: 1 },
        is_active: false,
      })
      .select("id")
      .single();
    if (plan.error) throw new Error(plan.error.message);
    planId = plan.data.id;

    const workspace = await admin
      .from("workspaces")
      .insert({ name: `Integration ${seed}`, slug: `itest-${seed}`, timezone: "UTC", owner_id: owner.userId, plan_id: planId })
      .select("id")
      .single();
    if (workspace.error) throw new Error(workspace.error.message);
    workspaceId = workspace.data.id;

    const member = await admin.from("workspace_members").insert({ workspace_id: workspaceId, user_id: owner.userId, role: "owner" });
    if (member.error) throw new Error(member.error.message);

    const account = await admin
      .from("social_accounts")
      .insert({
        workspace_id: workspaceId,
        platform: "facebook",
        account_type: "page",
        external_account_id: `9200${seed}00001`,
        display_name: `Integration page ${seed}`,
        status: "active",
      })
      .select("id")
      .single();
    if (account.error) throw new Error(account.error.message);

    for (let index = 0; index < POSTS; index += 1) {
      const post = await admin
        .from("posts")
        .insert({ workspace_id: workspaceId, author_id: owner.userId, title: `Race ${index}`, content: "Hello" })
        .select("id")
        .single();
      if (post.error) throw new Error(post.error.message);
      postIds.push(post.data.id);
      const variant = await admin
        .from("post_variants")
        .insert({ workspace_id: workspaceId, post_id: post.data.id, social_account_id: account.data.id, platform: "" });
      if (variant.error) throw new Error(variant.error.message);
    }
  });

  afterAll(async () => {
    if (!admin) return;
    // Hard delete of the test workspace: everything in it goes with it.
    if (workspaceId) await admin.from("workspaces").delete().eq("id", workspaceId);
    if (planId) await admin.from("subscription_plans").delete().eq("id", planId);
  });

  it("lets exactly the plan's number through and counts exactly those", async () => {
    const at = new Date(Date.now() + 86_400_000).toISOString();
    const results = await Promise.all(
      postIds.map((postId) => owner.db.rpc("schedule_post", { p_post_id: postId, p_scheduled_at: at, p_timezone: "UTC" })),
    );

    const succeeded = results.filter((result) => result.error === null);
    const refused = results.filter((result) => result.error !== null);
    expect(succeeded).toHaveLength(LIMIT);
    expect(refused).toHaveLength(POSTS - LIMIT);
    for (const result of refused) {
      expect(result.error).toMatchObject({ message: "LIMIT_REACHED", details: "max_scheduled_posts_per_month" });
    }

    const { data: counter } = await admin
      .from("usage_counters")
      .select("value")
      .eq("workspace_id", workspaceId)
      .eq("metric", "scheduled_posts")
      .single();
    expect(counter?.value).toBe(LIMIT);

    const { data: posts } = await admin.from("posts").select("status").eq("workspace_id", workspaceId);
    expect(posts?.filter((post) => post.status === "scheduled")).toHaveLength(LIMIT);
    expect(posts?.filter((post) => post.status === "draft")).toHaveLength(POSTS - LIMIT);

    // One audit entry per scheduled post, written by the function, with the caller as actor.
    const { data: audit } = await admin
      .from("activity_logs")
      .select("actor_id, entity_id")
      .eq("workspace_id", workspaceId)
      .eq("action", "post.scheduled");
    expect(audit).toHaveLength(LIMIT);
    expect(audit?.every((entry) => entry.actor_id === owner.userId)).toBe(true);
  });

  it("approval required: a direct schedule_post call for a draft is refused, an approved post passes", async () => {
    // Make room again and switch approval on.
    await admin.rpc("increment_usage", { p_workspace_id: workspaceId, p_metric: "scheduled_posts", p_amount: -1 });
    await admin.from("workspaces").update({ approval_required: true }).eq("id", workspaceId);
    const { data: draft } = await admin.from("posts").select("id, updated_at").eq("workspace_id", workspaceId).eq("status", "draft").limit(1).single();
    const postId = draft?.id ?? "";
    const at = new Date(Date.now() + 86_400_000).toISOString();

    const direct = await owner.db.rpc("schedule_post", { p_post_id: postId, p_scheduled_at: at, p_timezone: "UTC" });
    expect(direct.error).toMatchObject({ message: "FORBIDDEN", details: "approval_required" });

    // `approved` cannot be written to the table, only reached through approve_post.
    const forged = await owner.db.from("posts").update({ status: "approved" }).eq("id", postId).select("id");
    expect(forged.error).toMatchObject({ message: "FORBIDDEN", details: "post_status_transition" });

    const submitted = await owner.db.from("posts").update({ status: "pending_approval" }).eq("id", postId).select("updated_at").single();
    expect(submitted.error).toBeNull();
    const stale = await owner.db.rpc("approve_post", { p_post_id: postId, p_expected_updated_at: draft?.updated_at ?? "" });
    expect(stale.error).toMatchObject({ message: "CONFLICT", details: "stale_version" });
    const approved = await owner.db.rpc("approve_post", { p_post_id: postId, p_expected_updated_at: submitted.data?.updated_at ?? "" });
    expect(approved.error).toBeNull();

    const scheduled = await owner.db.rpc("schedule_post", { p_post_id: postId, p_scheduled_at: at, p_timezone: "UTC" });
    expect(scheduled.error).toBeNull();
  });
});

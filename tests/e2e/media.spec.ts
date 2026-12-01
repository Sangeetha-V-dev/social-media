import { randomUUID } from "node:crypto";

import { expect, test, type Browser } from "@playwright/test";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";

import type { Database } from "@/types/database.types";

import { getLocalSupabaseEnv } from "../helpers/local-supabase-env.mjs";

/**
 * Media library, with the users and posts from supabase/seed.sql on the local Supabase stack.
 *
 * Re-runnable: every file and row a run creates has a name that starts with
 * `e2e-<project>-`, and is removed before and after the tests. The clean-up uses the secret
 * key of the LOCAL stack only (refused for any other host): removing objects and rows that
 * the application itself only soft-deletes is not something a user session can do.
 */

const PASSWORD = "SocialFlow-Local-1!";
const ACME_ID = "aaaaaaaa-0000-4000-8000-000000000001";
const EDITOR_ID = "a0000000-0000-4000-8000-000000000003";
/** "Product update": the scheduled post of the seed. */
const SCHEDULED_POST_ID = "aaaaaaaa-0000-4000-8000-000000000103";
const MEDIA = "/w/acme/media";

const OWNER = "owner@acme.test";
const EDITOR = "editor@acme.test";
const VIEWER = "viewer@acme.test";

/** A 1×1 PNG. */
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
  "base64",
);

/** Each Playwright project attaches its file at its own position of the scheduled post. */
const POSITIONS: Record<string, number> = { chromium: 90, mobile: 91 };

type Db = SupabaseClient<Database>;

function localAdmin(): Db {
  const env = getLocalSupabaseEnv();
  const url = env.NEXT_PUBLIC_SUPABASE_URL;
  const secretKey = env.SUPABASE_SECRET_KEY;
  if (!url || !secretKey) throw new Error("The local Supabase stack did not report its URL and secret key.");
  const host = new URL(url).hostname;
  if (host !== "127.0.0.1" && host !== "localhost") {
    throw new Error("Refusing to use a secret key against a Supabase URL that is not local.");
  }
  return createClient<Database>(url, secretKey, { auth: { persistSession: false, autoRefreshToken: false } });
}

const prefixOf = (projectName: string) => `e2e-${projectName}-`;

/** Removes every asset this project's runs created: links, stored objects, rows, and their counted bytes. */
async function removeTestAssets(admin: Db, projectName: string) {
  const { data: assets, error } = await admin
    .from("media_assets")
    .select("id, file_name, storage_path, size_bytes, status")
    .eq("workspace_id", ACME_ID)
    .like("file_name", `${prefixOf(projectName)}%`);
  if (error) throw new Error(`Could not list the test assets: ${error.message}`);
  if (!assets || assets.length === 0) return;

  const ids = assets.map((asset) => asset.id);
  await admin.from("post_media").delete().eq("workspace_id", ACME_ID).in("media_asset_id", ids);
  await admin.storage.from("media").remove(assets.map((asset) => asset.storage_path));
  const { error: deleteError } = await admin.from("media_assets").delete().eq("workspace_id", ACME_ID).in("id", ids);
  if (deleteError) throw new Error(`Could not remove the test assets: ${deleteError.message}`);

  // Only real uploads were counted by `completeUploadAction`; the "protected" row is inserted by the test.
  const counted = assets.filter((asset) => asset.status === "ready" && !asset.file_name.endsWith("protected.png"));
  const bytes = counted.reduce((total, asset) => total + asset.size_bytes, 0);
  if (bytes > 0) {
    await admin.rpc("increment_usage", { p_workspace_id: ACME_ID, p_metric: "storage_bytes", p_amount: -bytes });
  }
}

/** Signs in through the real login form in a fresh context and lands on `next`. */
async function openAs(browser: Browser, baseURL: string | undefined, email: string, next: string) {
  const context = await browser.newContext({ baseURL });
  const page = await context.newPage();
  await page.goto(`/login?next=${encodeURIComponent(next)}`);
  await page.getByLabel(/^Email/).fill(email);
  await page.getByLabel(/^Password/).fill(PASSWORD);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.waitForURL(`**${next}`);
  return { context, page };
}

// The tests of one project share the cleanup, so they run one after another in one worker.
test.describe.configure({ mode: "default" });

let admin: Db;

test.beforeAll(async ({}, testInfo) => {
  admin = localAdmin();
  await removeTestAssets(admin, testInfo.project.name);
});

test.afterAll(async ({}, testInfo) => {
  if (admin) await removeTestAssets(admin, testInfo.project.name);
});

test("an editor uploads an image and sees it in the library", async ({ browser, baseURL }, testInfo) => {
  const fileName = `${prefixOf(testInfo.project.name)}${Date.now()}.png`;
  const { context, page } = await openAs(browser, baseURL, EDITOR, MEDIA);
  try {
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Media");

    await page.getByLabel("Files to upload").setInputFiles({ name: fileName, mimeType: "image/png", buffer: PNG });

    const uploads = page.getByRole("list", { name: "Uploads" });
    await expect(uploads.getByRole("status").filter({ hasText: fileName })).toContainText("Uploaded");

    // The page reloads its data after the upload: the file is now in the grid.
    const tile = page.getByRole("list", { name: "Media files" }).getByRole("link", { name: new RegExp(fileName) });
    await expect(tile).toBeVisible();

    // The row holds what Storage really received, and the file is in the workspace's folder.
    const { data: asset } = await admin
      .from("media_assets")
      .select("status, mime_type, size_bytes, storage_path, uploaded_by, kind")
      .eq("workspace_id", ACME_ID)
      .eq("file_name", fileName)
      .single();
    expect(asset).toMatchObject({
      status: "ready",
      mime_type: "image/png",
      kind: "image",
      size_bytes: PNG.length,
      uploaded_by: EDITOR_ID,
    });
    expect(asset?.storage_path.startsWith(`${ACME_ID}/`)).toBe(true);

    // Details open from the grid and can be edited with the keyboard alone.
    await tile.focus();
    await page.keyboard.press("Enter");
    const drawer = page.getByRole("dialog", { name: "File details" });
    await expect(drawer).toBeVisible();
    await drawer.getByLabel("Alt text").fill("A single test pixel");
    await drawer.getByRole("button", { name: "Save details" }).click();
    await expect
      .poll(async () => {
        const { data } = await admin
          .from("media_assets")
          .select("alt_text")
          .eq("workspace_id", ACME_ID)
          .eq("file_name", fileName)
          .single();
        return data?.alt_text;
      })
      .toBe("A single test pixel");
  } finally {
    await context.close();
  }
});

test("a file type that is not allowed is refused and never reaches the library", async ({ browser, baseURL }, testInfo) => {
  const fileName = `${prefixOf(testInfo.project.name)}notes.txt`;
  const { context, page } = await openAs(browser, baseURL, EDITOR, MEDIA);
  try {
    await page
      .getByLabel("Files to upload")
      .setInputFiles({ name: fileName, mimeType: "text/plain", buffer: Buffer.from("not an image") });

    const refusal = page.getByRole("list", { name: "Uploads" }).getByRole("alert").filter({ hasText: fileName });
    await expect(refusal).toContainText("This file type cannot be uploaded");

    const { count } = await admin
      .from("media_assets")
      .select("id", { count: "exact", head: true })
      .eq("workspace_id", ACME_ID)
      .eq("file_name", fileName);
    expect(count).toBe(0);
  } finally {
    await context.close();
  }
});

test("a file used by a scheduled post cannot be deleted", async ({ browser, baseURL }, testInfo) => {
  const project = testInfo.project.name;
  const position = POSITIONS[project];
  if (position === undefined) throw new Error(`No media position is assigned to the Playwright project "${project}".`);

  // A ready asset attached to the seed's scheduled post. No stored object is needed for this rule.
  const assetId = randomUUID();
  const fileName = `${prefixOf(project)}protected.png`;
  const { error: assetError } = await admin.from("media_assets").insert({
    id: assetId,
    workspace_id: ACME_ID,
    uploaded_by: EDITOR_ID,
    storage_path: `${ACME_ID}/${assetId}/${fileName}`,
    file_name: fileName,
    mime_type: "image/png",
    kind: "image",
    size_bytes: PNG.length,
    status: "ready",
  });
  if (assetError) throw new Error(`Could not create the test asset: ${assetError.message}`);
  const { error: linkError } = await admin.from("post_media").insert({
    workspace_id: ACME_ID,
    post_id: SCHEDULED_POST_ID,
    media_asset_id: assetId,
    position,
  });
  if (linkError) throw new Error(`Could not attach the test asset: ${linkError.message}`);

  const { context, page } = await openAs(browser, baseURL, OWNER, `${MEDIA}?asset=${assetId}`);
  try {
    const drawer = page.getByRole("dialog", { name: "File details" });
    await expect(drawer).toBeVisible();
    // The "used in" list names the scheduled post.
    await expect(drawer.getByRole("link", { name: "Product update" })).toBeVisible();

    await drawer.getByRole("button", { name: "Delete file" }).first().click();
    await page.getByRole("dialog", { name: "Delete this file?" }).getByRole("button", { name: "Delete file" }).click();

    await expect(drawer.getByRole("alert").filter({ hasText: "scheduled post" })).toContainText("cannot be deleted");

    const { data: asset } = await admin.from("media_assets").select("deleted_at").eq("id", assetId).single();
    expect(asset?.deleted_at).toBeNull();
  } finally {
    await context.close();
  }
});

test("a viewer can browse the library but has no upload control", async ({ browser, baseURL }) => {
  const { context, page } = await openAs(browser, baseURL, VIEWER, MEDIA);
  try {
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Media");
    await expect(page.getByRole("search", { name: "Search the media library" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Choose files" })).toHaveCount(0);
    await expect(page.getByLabel("Files to upload")).toHaveCount(0);
  } finally {
    await context.close();
  }
});

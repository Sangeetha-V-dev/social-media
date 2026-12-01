import type { Browser, BrowserContextOptions } from "@playwright/test";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";

import type { Database } from "@/types/database.types";

import { getLocalSupabaseEnv } from "../helpers/local-supabase-env.mjs";

/**
 * Shared by comments.spec.ts and inbox.spec.ts.
 *
 * There is no seeded engagement data, and comments and messages can only be written with the
 * secret key (the app writes them from webhooks and the sync job). The specs therefore insert
 * their own rows with the secret key of the LOCAL stack, on the seeded mock accounts of the
 * workspace `acme`, and delete them again. Every row carries a tag that is unique to the run
 * and the Playwright project, so the two projects and repeated runs never see each other's rows.
 */

export const PASSWORD = "SocialFlow-Local-1!";
export const ACME_ID = "aaaaaaaa-0000-4000-8000-000000000001";
export const OWNER = "owner@acme.test";
export const VIEWER = "viewer@acme.test";

/** Seeded mock accounts of acme (supabase/seed.sql). */
export const ACCOUNTS = {
  facebook: { id: "aaaaaaaa-0000-4000-8000-0000000000a1", name: "Acme (mock Facebook Page)" },
  linkedin: { id: "aaaaaaaa-0000-4000-8000-0000000000a2", name: "Acme (mock LinkedIn Page)" },
  instagram: { id: "aaaaaaaa-0000-4000-8000-0000000000a3", name: "Acme (mock Instagram, needs reconnect)" },
} as const;

export type Db = SupabaseClient<Database>;

/** Secret-key client for the local stack only. */
export function localAdmin(): Db {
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

/** Signs in through the real login form in a fresh context and lands on `next`. */
export async function openAs(
  browser: Browser,
  baseURL: string | undefined,
  email: string,
  next: string,
  options: BrowserContextOptions = {},
) {
  const context = await browser.newContext({ baseURL, ...options });
  const page = await context.newPage();
  await page.goto(`/login?next=${encodeURIComponent(next)}`);
  await page.getByLabel(/^Email/).fill(email);
  await page.getByLabel(/^Password/).fill(PASSWORD);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.waitForURL((url) => url.pathname === next.split("?")[0]);
  return { context, page };
}

export function must<T>(result: { data: T; error: { message: string } | null }, what: string): NonNullable<T> {
  if (result.error || result.data === null || result.data === undefined) {
    throw new Error(`Could not ${what}: ${result.error?.message ?? "no row returned"}`);
  }
  return result.data;
}

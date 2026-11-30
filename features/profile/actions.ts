"use server";

import { revalidatePath } from "next/cache";
import { cookies } from "next/headers";

import { env } from "@/config/env";
import { internalFailure, validationFailure } from "@/features/workspaces/action-helpers";
import { getSession } from "@/lib/dal/session";
import { createClient } from "@/lib/supabase/server";
import { fail, ok, type ActionResult } from "@/lib/utils/result";
import { THEME_COOKIE, type Theme } from "@/lib/utils/theme";

import { PROFILE_COLUMNS, toProfileDto } from "./queries";
import {
  updateProfileSchema,
  updateThemeSchema,
  type UpdateProfileInput,
  type UpdateThemeInput,
} from "./schemas";
import type { ProfileDto } from "./types";

/**
 * Profile Server Actions (docs/API_DOCUMENTATION.md 4.2). Account-level: there is no
 * workspace and no permission step, because a user changes only their own row. The row id
 * always comes from the verified session, never from the input.
 */

const ONE_YEAR_SECONDS = 60 * 60 * 24 * 365;

/**
 * Mirrors the saved theme to the `theme` cookie, which the inline script in the root layout
 * reads before first paint. Not httpOnly on purpose: that script and the theme toggle read it.
 */
async function setThemeCookie(theme: Theme): Promise<void> {
  const cookieStore = await cookies();
  cookieStore.set(THEME_COOKIE, theme, {
    path: "/",
    maxAge: ONE_YEAR_SECONDS,
    sameSite: "lax",
    secure: env.NODE_ENV === "production",
  });
}

/** Saves the name, time zone and theme of the signed-in user. */
export async function updateProfileAction(
  input: UpdateProfileInput,
): Promise<ActionResult<ProfileDto>> {
  const user = await getSession();
  if (!user) return fail("UNAUTHENTICATED", "Sign in to continue.");

  const parsed = updateProfileSchema.safeParse(input);
  if (!parsed.success) return validationFailure(parsed.error);
  const { fullName, timezone, theme } = parsed.data;

  const supabase = await createClient();
  const { data, error } = await supabase
    .from("profiles")
    .update({ full_name: fullName, timezone, theme })
    .eq("id", user.id)
    .select(PROFILE_COLUMNS)
    .maybeSingle();

  if (error) return internalFailure("Profile update failed", error);
  if (!data) return fail("NOT_FOUND", "Your profile could not be found. Sign out and sign in again.");

  await setThemeCookie(theme);
  // The name is shown in the application shell of every workspace.
  revalidatePath("/(app)/w/[workspaceSlug]", "layout");

  return ok(toProfileDto(data, user.email));
}

/** Saves only the theme, for the theme switch in the user menu. */
export async function updateThemeAction(input: UpdateThemeInput): Promise<ActionResult> {
  const user = await getSession();
  if (!user) return fail("UNAUTHENTICATED", "Sign in to continue.");

  const parsed = updateThemeSchema.safeParse(input);
  if (!parsed.success) return validationFailure(parsed.error);

  const supabase = await createClient();
  const { error } = await supabase
    .from("profiles")
    .update({ theme: parsed.data.theme })
    .eq("id", user.id);

  if (error) return internalFailure("Theme update failed", error);

  await setThemeCookie(parsed.data.theme);
  return ok();
}

import "server-only";

import { requireSession } from "@/lib/dal/session";
import { logger } from "@/lib/logger";
import { createClient } from "@/lib/supabase/server";
import { isTheme } from "@/lib/utils/theme";

import type { ProfileDto } from "./types";

/** Columns of `profiles` that the profile DTO is built from. */
export const PROFILE_COLUMNS =
  "id, full_name, avatar_url, timezone, theme, onboarding_completed_at";

export type ProfileRow = {
  id: string;
  full_name: string | null;
  avatar_url: string | null;
  timezone: string;
  theme: string;
  onboarding_completed_at: string | null;
};

export function toProfileDto(row: ProfileRow, email: string | null): ProfileDto {
  return {
    id: row.id,
    email,
    fullName: row.full_name?.trim() || null,
    avatarUrl: row.avatar_url,
    timezone: row.timezone,
    theme: isTheme(row.theme) ? row.theme : "system",
    onboardingCompletedAt: row.onboarding_completed_at,
  };
}

/**
 * The profile of the signed-in user. Redirects to /login when signed out. `profiles` is
 * own-row only under Row Level Security; the explicit id filter says the same thing.
 */
export async function getProfile(): Promise<ProfileDto> {
  const user = await requireSession();
  const supabase = await createClient();

  const { data, error } = await supabase
    .from("profiles")
    .select(PROFILE_COLUMNS)
    .eq("id", user.id)
    .maybeSingle();

  if (error || !data) {
    logger.error("Profile lookup failed", {
      code: error?.code ?? null,
      reason: error?.message ?? "profile_row_missing",
    });
    throw new Error("Profile lookup failed");
  }

  return toProfileDto(data, user.email);
}

import type { Theme } from "@/lib/utils/theme";

/** The profile of the signed-in user. Personal settings that follow them across workspaces. */
export type ProfileDto = {
  id: string;
  /** From the verified session; it is not stored in `profiles`. */
  email: string | null;
  fullName: string | null;
  avatarUrl: string | null;
  timezone: string;
  theme: Theme;
  /** ISO timestamp, or null while the first-run flow is not finished. */
  onboardingCompletedAt: string | null;
};

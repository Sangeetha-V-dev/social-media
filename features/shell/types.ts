import type { Role } from "@/lib/dal/permissions";
import type { Theme } from "@/lib/utils/theme";

/** One workspace the signed-in user is an active member of. */
export type MyWorkspaceDto = {
  id: string;
  name: string;
  slug: string;
  role: Role;
  /** Storage path of the logo, or null. */
  logoPath: string | null;
};

/** What the shell shows about the signed-in user. */
export type ShellProfileDto = {
  fullName: string | null;
  avatarUrl: string | null;
  email: string | null;
  theme: Theme;
};

/**
 * Real counts behind the dashboard's setup checklist. `null` means the count
 * could not be read; the UI then says so instead of guessing.
 */
export type SetupProgressDto = {
  connectedAccounts: number | null;
  posts: number | null;
  members: number | null;
};

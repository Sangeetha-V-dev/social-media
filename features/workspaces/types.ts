import type { Role } from "@/lib/dal/permissions";

/** Workspace details for the settings form. */
export type WorkspaceDto = {
  id: string;
  slug: string;
  name: string;
  timezone: string;
  logoPath: string | null;
  approvalRequired: boolean;
};

/** One row on the /workspaces page. */
export type WorkspaceListItemDto = {
  id: string;
  slug: string;
  name: string;
  timezone: string;
  logoPath: string | null;
  /** Role of the signed-in user in this workspace. */
  role: Role;
};

/** What the workspace settings page needs: the workspace and what the caller may do with it. */
export type WorkspaceSettingsDto = {
  workspace: WorkspaceDto;
  role: Role;
  canUpdate: boolean;
  canDelete: boolean;
};

export type CreateWorkspaceResultDto = { slug: string };

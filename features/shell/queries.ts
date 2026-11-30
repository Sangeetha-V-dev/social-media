import "server-only";

import { isRole } from "@/lib/dal/permissions";
import { getSession } from "@/lib/dal/session";
import { requireWorkspace } from "@/lib/dal/workspace";
import { logger } from "@/lib/logger";
import { createClient } from "@/lib/supabase/server";
import { isTheme } from "@/lib/utils/theme";

import type { MyWorkspaceDto, SetupProgressDto, ShellProfileDto } from "./types";

/** Hard cap on the switcher list; a user with more memberships uses the /workspaces page. */
const MAX_SWITCHER_WORKSPACES = 50;

/**
 * Workspaces the signed-in user is an active member of, by name, for the
 * workspace switcher. Empty when signed out.
 */
export async function listMyWorkspaces(): Promise<MyWorkspaceDto[]> {
  const user = await getSession();
  if (!user) return [];

  const supabase = await createClient();
  const { data, error } = await supabase
    .from("workspaces")
    .select("id, slug, name, logo_path, workspace_members!inner(role, status, user_id)")
    .is("deleted_at", null)
    .eq("workspace_members.user_id", user.id)
    .eq("workspace_members.status", "active")
    .order("name", { ascending: true })
    .limit(MAX_SWITCHER_WORKSPACES);

  if (error) {
    logger.error("Workspace list failed", { code: error.code, message: error.message });
    throw new Error("Workspace list failed");
  }

  return data.flatMap((row) => {
    const role = row.workspace_members[0]?.role;
    if (!isRole(role)) return [];
    return [{ id: row.id, name: row.name, slug: row.slug, role, logoPath: row.logo_path }];
  });
}

/** Name, avatar, email and theme of the signed-in user. Null when signed out. */
export async function getShellProfile(): Promise<ShellProfileDto | null> {
  const user = await getSession();
  if (!user) return null;

  const supabase = await createClient();
  const { data, error } = await supabase
    .from("profiles")
    .select("full_name, avatar_url, theme")
    .eq("id", user.id)
    .maybeSingle();

  if (error) {
    logger.error("Profile lookup failed", { code: error.code, message: error.message });
    throw new Error("Profile lookup failed");
  }

  return {
    fullName: data?.full_name?.trim() || null,
    avatarUrl: data?.avatar_url ?? null,
    email: user.email,
    theme: isTheme(data?.theme) ? data.theme : "system",
  };
}

/**
 * Counts for the dashboard's setup checklist, read with the caller's session
 * (Row Level Security applies). A count that fails is returned as null.
 */
export async function getSetupProgress(workspaceSlug: string): Promise<SetupProgressDto> {
  const { workspace, supabase } = await requireWorkspace(workspaceSlug);

  const [accounts, posts, members] = await Promise.all([
    supabase
      .from("social_accounts")
      .select("id", { count: "exact", head: true })
      .eq("workspace_id", workspace.id)
      .neq("status", "disconnected"),
    supabase
      .from("posts")
      .select("id", { count: "exact", head: true })
      .eq("workspace_id", workspace.id),
    supabase
      .from("workspace_members")
      .select("id", { count: "exact", head: true })
      .eq("workspace_id", workspace.id)
      .eq("status", "active"),
  ]);

  for (const [name, result] of [
    ["social_accounts", accounts],
    ["posts", posts],
    ["workspace_members", members],
  ] as const) {
    if (result.error) {
      logger.warn("Setup progress count failed", {
        table: name,
        code: result.error.code,
        workspaceId: workspace.id,
      });
    }
  }

  return {
    connectedAccounts: accounts.error ? null : accounts.count,
    posts: posts.error ? null : posts.count,
    members: members.error ? null : members.count,
  };
}

import { Plus } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";

import { PageHeader } from "@/components/shared/page-header";
import { buttonVariants } from "@/components/ui/button";
import { signOutAction } from "@/features/auth/actions";
import { StandalonePage } from "@/features/workspaces/components/standalone-page";
import { WorkspaceList } from "@/features/workspaces/components/workspace-list";
import { listUserWorkspaces } from "@/features/workspaces/queries";
import { routes } from "@/lib/constants/routes";
import { requireSession } from "@/lib/dal/session";

export const metadata: Metadata = { title: "Your workspaces" };

/**
 * Where a signed-in user lands: pick a workspace or create one. A user without any
 * workspace is sent to onboarding, so this page never shows an empty list.
 */
export default async function WorkspacesPage() {
  await requireSession(routes.workspaces());
  const workspaces = await listUserWorkspaces();
  if (workspaces.length === 0) redirect(routes.onboarding());

  return (
    <StandalonePage width="lg" signOutAction={signOutAction}>
      <PageHeader
        title="Your workspaces"
        description="Choose a workspace to open. Each one has its own accounts, posts and team."
        className="pb-0"
        actions={
          <Link href={routes.onboarding()} className={buttonVariants({ variant: "primary" })}>
            <Plus aria-hidden="true" className="size-4" />
            Create workspace
          </Link>
        }
      />
      <WorkspaceList workspaces={workspaces} />
    </StandalonePage>
  );
}

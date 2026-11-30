import type { Metadata } from "next";

import { PageHeader } from "@/components/shared/page-header";
import { signOutAction } from "@/features/auth/actions";
import { ChangePasswordForm } from "@/features/settings/components/change-password-form";
import { SignOutEverywhereCard, TwoFactorNotice } from "@/features/settings/components/security-cards";
import { requireWorkspace } from "@/lib/dal/workspace";

export const metadata: Metadata = { title: "Security settings" };

/** Password and sessions of the signed-in user. Personal: the same in every workspace. */
export default async function SecuritySettingsPage({
  params,
}: PageProps<"/w/[workspaceSlug]/settings/security">) {
  const { workspaceSlug } = await params;
  // The page sits inside a workspace: not-found for non-members.
  await requireWorkspace(workspaceSlug);

  return (
    <div className="flex max-w-2xl flex-col gap-6">
      <PageHeader
        title="Security"
        description="Your password and the devices you are signed in on."
        className="pb-0"
      />
      <ChangePasswordForm />
      <SignOutEverywhereCard signOutAction={signOutAction} />
      <TwoFactorNotice />
    </div>
  );
}

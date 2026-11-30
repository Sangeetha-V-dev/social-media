import type { Metadata } from "next";

import { PageHeader } from "@/components/shared/page-header";
import { ProfileForm } from "@/features/profile/components/profile-form";
import { getProfile } from "@/features/profile/queries";
import { listTimeZones } from "@/features/workspaces/time-zones";
import { requireWorkspace } from "@/lib/dal/workspace";

export const metadata: Metadata = { title: "Profile settings" };

/** Personal settings. They follow the user into every workspace. */
export default async function ProfileSettingsPage({
  params,
}: PageProps<"/w/[workspaceSlug]/settings/profile">) {
  const { workspaceSlug } = await params;
  // The page sits inside a workspace: not-found for non-members.
  await requireWorkspace(workspaceSlug);
  const profile = await getProfile();

  return (
    <div className="flex max-w-2xl flex-col gap-6">
      <PageHeader
        title="Profile"
        description="Your name, time zone and theme. These are the same in every workspace."
        className="pb-0"
      />
      <ProfileForm profile={profile} timeZones={listTimeZones()} />
    </div>
  );
}

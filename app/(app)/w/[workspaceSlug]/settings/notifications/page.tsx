import type { Metadata } from "next";

import { PageHeader } from "@/components/shared/page-header";
import { NotificationSettingsForm } from "@/features/settings/components/notification-settings-form";
import { getNotificationSettings } from "@/features/settings/queries";
import { requireWorkspace } from "@/lib/dal/workspace";

export const metadata: Metadata = { title: "Notification settings" };

/** Personal notification preferences. They follow the user into every workspace. */
export default async function NotificationSettingsPage({
  params,
}: PageProps<"/w/[workspaceSlug]/settings/notifications">) {
  const { workspaceSlug } = await params;
  // The page sits inside a workspace: not-found for non-members.
  await requireWorkspace(workspaceSlug);
  const settings = await getNotificationSettings();

  return (
    <div className="flex max-w-2xl flex-col gap-6">
      <PageHeader
        title="Notifications"
        description="Choose what you are told about, in the app and by email. These are the same in every workspace."
        className="pb-0"
      />
      <NotificationSettingsForm settings={settings} />
    </div>
  );
}

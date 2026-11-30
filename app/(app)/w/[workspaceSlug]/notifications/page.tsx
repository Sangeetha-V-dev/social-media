import type { Metadata } from "next";
import Link from "next/link";

import { PageHeader } from "@/components/shared/page-header";
import { buttonVariants } from "@/components/ui/button";
import {
  NotificationsList,
  type NotificationListItem,
  type NotificationsListFilter,
} from "@/features/notifications/components/notifications-list";
import { listNotificationsPage, parseNotificationFilter } from "@/features/notifications/list-queries";
import { countUnreadNotifications } from "@/features/notifications/queries";
import { routes } from "@/lib/constants/routes";
import { requireWorkspacePermission } from "@/lib/dal/workspace";
import { formatInTimeZone } from "@/lib/utils/timezone";
import { cursorSchema } from "@/lib/validations/common";

export const metadata: Metadata = { title: "Notifications" };

const FILTERS: readonly NotificationsListFilter[] = [
  { id: "all", label: "All" },
  { id: "unread", label: "Unread" },
  { id: "problems", label: "Problems" },
];

/** Every notification sent to the signed-in user in this workspace, newest first. */
export default async function NotificationsPage({
  params,
  searchParams,
}: PageProps<"/w/[workspaceSlug]/notifications">) {
  const { workspaceSlug } = await params;
  // Not-found for non-members and for roles without the section's permission.
  const { workspace } = await requireWorkspacePermission(workspaceSlug, "workspace.read");
  const query = await searchParams;
  const filter = parseNotificationFilter(query.filter);
  const cursor = cursorSchema.safeParse(Array.isArray(query.cursor) ? query.cursor[0] : query.cursor);

  const [page, unreadCount] = await Promise.all([
    listNotificationsPage(workspace.slug, filter, cursor.success ? cursor.data : null),
    countUnreadNotifications(workspace.slug),
  ]);
  const workspaceRoutes = routes.workspace(workspace.slug);

  const items: NotificationListItem[] = page.items.map((item) => ({
    ...item,
    createdAtLabel: formatInTimeZone(new Date(item.createdAt), workspace.timezone),
  }));

  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col">
      <PageHeader
        title="Notifications"
        description={`Every notification sent to you in this workspace. Times are in ${workspace.timezone}.`}
        actions={
          <Link
            href={workspaceRoutes.settings.notifications()}
            className={buttonVariants({ variant: "secondary" })}
          >
            Notification preferences
          </Link>
        }
      />
      <NotificationsList
        // A new page or filter starts from the server's list again.
        key={`${filter}:${cursor.success ? cursor.data : ""}`}
        workspaceSlug={workspace.slug}
        items={items}
        unreadCount={unreadCount}
        baseHref={workspaceRoutes.notifications()}
        filters={FILTERS}
        activeFilterId={filter}
        previousCursor={page.previousCursor}
        nextCursor={page.nextCursor}
      />
    </div>
  );
}

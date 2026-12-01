import type { Metadata } from "next";
import Link from "next/link";

import { PageHeader } from "@/components/shared/page-header";
import { PermissionGate } from "@/components/shared/permission-gate";
import { buttonVariants } from "@/components/ui/button";
import { listComposerTargets } from "@/features/posts/queries";
import { dateInZone, getCalendarRange, isDateString, rangeTitle } from "@/features/scheduler/calendar-range";
import { Calendar } from "@/features/scheduler/components/calendar";
import { PublisherHealth } from "@/features/scheduler/components/publisher-health";
import { getPublisherHealth, listCalendarPosts } from "@/features/scheduler/queries";
import { calendarParamsSchema } from "@/features/scheduler/schemas";
import { routes } from "@/lib/constants/routes";
import { can } from "@/lib/dal/permissions";
import { requireWorkspacePermission } from "@/lib/dal/workspace";
import { formatUtcOffset, getUtcOffsetMinutes } from "@/lib/utils/timezone";

export const metadata: Metadata = { title: "Calendar" };

function first(value: string | string[] | undefined): string | undefined {
  const single = Array.isArray(value) ? value[0] : value;
  return single ? single : undefined;
}

/**
 * Scheduled and published posts by day, always in the workspace time zone. Every member can
 * read it; moving and cancelling are offered only to roles that may schedule, and the Server
 * Actions check the role again.
 */
export default async function CalendarPage({ params, searchParams }: PageProps<"/w/[workspaceSlug]/calendar">) {
  const { workspaceSlug } = await params;
  // Not-found for non-members and for roles without the section's permission.
  const ctx = await requireWorkspacePermission(workspaceSlug, "workspace.read");
  const query = await searchParams;

  const parsed = calendarParamsSchema.parse({
    view: first(query.view),
    date: first(query.date),
    account: first(query.account),
    status: first(query.status),
  });

  const timeZone = ctx.workspace.timezone;
  const now = new Date();
  const today = dateInZone(now, timeZone);
  const view = parsed.view ?? "month";
  const anchor = parsed.date && isDateString(parsed.date) ? parsed.date : today;
  const range = getCalendarRange(view, anchor, timeZone);

  const [data, targets, health] = await Promise.all([
    listCalendarPosts(workspaceSlug, range, {
      accountIds: parsed.account ? [parsed.account] : undefined,
      statuses: parsed.status ? [parsed.status] : undefined,
    }),
    listComposerTargets(workspaceSlug),
    getPublisherHealth(workspaceSlug),
  ]);

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Calendar"
        description={`Scheduled and published posts by day. Times are shown in ${timeZone}.`}
        className="pb-0"
        actions={
          <PermissionGate role={ctx.role} permission="posts.create">
            <Link href={routes.workspace(ctx.workspace.slug).create()} className={buttonVariants({ variant: "primary" })}>
              Create post
            </Link>
          </PermissionGate>
        }
      />

      <Calendar
        workspaceSlug={ctx.workspace.slug}
        workspaceId={ctx.workspace.id}
        timeZone={timeZone}
        timeZoneOffset={formatUtcOffset(getUtcOffsetMinutes(now, timeZone))}
        today={today}
        range={range}
        title={rangeTitle(range)}
        posts={data.posts}
        truncated={data.truncated}
        accounts={targets.map((target) => ({ id: target.accountId, name: target.displayName, platform: target.platform }))}
        filters={{ account: parsed.account, status: parsed.status }}
        canSchedule={can(ctx.role, "posts.schedule")}
        canCreate={can(ctx.role, "posts.create")}
      />

      {health ? <PublisherHealth health={health} timezone={timeZone} /> : null}
    </div>
  );
}

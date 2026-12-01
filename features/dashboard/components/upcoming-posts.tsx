import { CalendarDays } from "lucide-react";
import Link from "next/link";

import { PlatformIcon } from "@/components/shared/platform-icon";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { focusRing } from "@/components/ui/styles";
import { routes } from "@/lib/constants/routes";
import { can } from "@/lib/dal/permissions";
import { requireWorkspace } from "@/lib/dal/workspace";
import { cn } from "@/lib/utils/cn";
import { formatRelativeTime } from "@/lib/utils/format";
import { formatInTimeZone } from "@/lib/utils/timezone";

import { listUpcomingPosts } from "../queries";
import { WidgetCard, WidgetEmpty } from "./widget-card";

const LIMIT = 5;

/** The next posts waiting to be published, in the workspace time zone. */
export async function UpcomingPosts({ workspaceSlug }: { workspaceSlug: string }) {
  const { workspace, role } = await requireWorkspace(workspaceSlug);
  const jobs = await listUpcomingPosts(workspaceSlug, LIMIT);
  const workspaceRoutes = routes.workspace(workspace.slug);
  const now = new Date();

  return (
    <WidgetCard
      title="Upcoming posts"
      action={
        <Link href={workspaceRoutes.calendar()} className={buttonVariants({ variant: "link" })}>
          Open calendar
        </Link>
      }
    >
      {jobs.length === 0 ? (
        <WidgetEmpty
          icon={<CalendarDays />}
          title="Nothing is scheduled"
          description="Posts you schedule appear here in the order they go out."
          action={
            can(role, "posts.create") ? (
              <Link href={workspaceRoutes.create()} className={buttonVariants({ variant: "secondary", size: "sm" })}>
                Create a post
              </Link>
            ) : null
          }
        />
      ) : (
        <>
          <ul className="flex flex-col divide-y divide-border">
            {jobs.map((job) => {
              const when = new Date(job.scheduledAt);
              return (
                <li key={job.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 py-3 first:pt-0 last:pb-0">
                  <div className="flex min-w-0 flex-1 basis-56 flex-col gap-1">
                    <Link
                      href={workspaceRoutes.post(job.postId)}
                      className={cn(
                        "w-fit max-w-full truncate rounded-control text-sm font-medium text-text hover:underline",
                        focusRing,
                      )}
                    >
                      {job.label ?? "Post"}
                    </Link>
                    <div className="flex flex-wrap items-center gap-2 text-xs text-muted">
                      {job.account ? (
                        <span className="inline-flex min-w-0 items-center gap-1.5">
                          {job.account.platform ? (
                            <PlatformIcon platform={job.account.platform} size="sm" />
                          ) : null}
                          <span className="truncate">{job.account.name}</span>
                        </span>
                      ) : null}
                      {job.retrying ? <Badge variant="warning">Retrying</Badge> : null}
                    </div>
                  </div>
                  <p className="shrink-0 text-xs text-muted tabular-nums">
                    <time dateTime={job.scheduledAt}>{formatInTimeZone(when, workspace.timezone)}</time>
                    <span className="block sm:text-right">{formatRelativeTime(when, now)}</span>
                  </p>
                </li>
              );
            })}
          </ul>
          <p className="mt-4 text-xs text-muted">Times are in the workspace time zone ({workspace.timezone}).</p>
        </>
      )}
    </WidgetCard>
  );
}

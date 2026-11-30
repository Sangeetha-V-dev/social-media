import { Badge, type BadgeVariant } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { requireWorkspacePermission } from "@/lib/dal/workspace";
import { formatRelativeTime } from "@/lib/utils/format";
import { formatInTimeZone } from "@/lib/utils/timezone";

import { getJobHealth } from "../queries";
import type { JobHealthDto } from "../types";

const JOB_LABELS: Readonly<Record<string, { label: string; schedule: string }>> = {
  "publish-due-posts": { label: "Publish scheduled posts", schedule: "Every minute" },
  "run-automations": { label: "Run automations", schedule: "Every minute" },
  "sync-engagement": { label: "Sync comments and messages", schedule: "Every 5 minutes" },
  "refresh-tokens": { label: "Refresh account access", schedule: "Every hour" },
  "sync-analytics": { label: "Sync analytics", schedule: "Every hour" },
  "train-predictions": { label: "Train predictions", schedule: "Every day" },
  cleanup: { label: "Clean up old data", schedule: "Every day" },
};

function statusBadge(job: JobHealthDto): { label: string; variant: BadgeVariant } {
  if (!job.lastRun) return { label: "Never run", variant: "neutral" };
  if (job.lastRun.status === "failed") return { label: "Last run failed", variant: "danger" };
  if (job.lastRun.status === "running") return { label: "Running", variant: "info" };
  return { label: "OK", variant: "success" };
}

/**
 * Last run of every background job, for owners and admins. A job without a recorded run
 * says "Never run"; no time is made up for it.
 */
export async function JobHealthPanel({ workspaceSlug }: { workspaceSlug: string }) {
  const { workspace } = await requireWorkspacePermission(workspaceSlug, "workspace.update");
  const jobs = await getJobHealth(workspaceSlug);
  const now = new Date();

  return (
    <Card>
      <CardHeader className="flex-col gap-1">
        <CardTitle as="h2">Background jobs</CardTitle>
        <p className="text-sm text-muted">
          The jobs that publish, sync and clean up for every workspace. Times are in the workspace time
          zone ({workspace.timezone}).
        </p>
      </CardHeader>
      <CardContent>
        <ul className="flex flex-col divide-y divide-border">
          {jobs.map((job) => {
            const info = JOB_LABELS[job.jobName];
            const badge = statusBadge(job);
            return (
              <li
                key={job.jobName}
                className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1 py-3 first:pt-0 last:pb-0"
              >
                <div className="flex min-w-0 flex-col gap-0.5">
                  <span className="text-sm font-medium wrap-anywhere text-text">
                    {info?.label ?? job.jobName}
                  </span>
                  <span className="text-xs text-muted">
                    {info ? `${info.schedule}. ` : ""}
                    {job.lastRun ? (
                      <>
                        Last run{" "}
                        <time dateTime={job.lastRun.startedAt}>
                          {formatInTimeZone(new Date(job.lastRun.startedAt), workspace.timezone)}
                        </time>{" "}
                        ({formatRelativeTime(job.lastRun.startedAt, now)}).
                      </>
                    ) : (
                      "No run has been recorded."
                    )}
                    {job.lastRun && job.lastRun.status !== "succeeded" ? (
                      <>
                        {" "}
                        {job.lastSucceededAt
                          ? `Last success ${formatRelativeTime(job.lastSucceededAt, now)}.`
                          : "No successful run is recorded."}
                      </>
                    ) : null}
                  </span>
                </div>
                <Badge variant={badge.variant} className="shrink-0">
                  {badge.label}
                </Badge>
              </li>
            );
          })}
        </ul>
      </CardContent>
    </Card>
  );
}

export function JobHealthSkeleton() {
  return (
    <Card aria-busy="true">
      <span className="sr-only" role="status">
        Loading background jobs
      </span>
      <CardHeader>
        <Skeleton className="h-5 w-40" />
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {Array.from({ length: 4 }, (_, index) => (
          <div key={index} className="flex items-center justify-between gap-4">
            <Skeleton className="h-4 w-1/2" />
            <Skeleton className="h-5 w-16" />
          </div>
        ))}
      </CardContent>
    </Card>
  );
}

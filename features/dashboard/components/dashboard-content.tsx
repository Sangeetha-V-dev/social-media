import { Suspense, type ReactNode } from "react";

import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { getSetupProgress } from "@/features/shell/queries";
import { requireWorkspace } from "@/lib/dal/workspace";

import { isEmptyWorkspace } from "../mappers";
import { AccountHealth } from "./account-health";
import { NeedsAttention } from "./needs-attention";
import { SetupChecklist } from "./setup-checklist";
import { StatCardSkeleton } from "./stat-card";
import {
  EngagementStat,
  PublishedPostsStat,
  ScheduledPostsStat,
  UnreadInboxStat,
} from "./stat-cards";
import { UpcomingPosts } from "./upcoming-posts";
import { WidgetSkeleton } from "./widget-card";
import { WidgetErrorBoundary } from "./widget-error-boundary";

/** One widget: its own error boundary around its own Suspense boundary. */
function Widget({ title, fallback, children }: { title: string; fallback: ReactNode; children: ReactNode }) {
  return (
    <WidgetErrorBoundary title={title}>
      <Suspense fallback={fallback}>{children}</Suspense>
    </WidgetErrorBoundary>
  );
}

function StatFallback({ title }: { title: string }) {
  return (
    <div aria-busy="true">
      <span className="sr-only" role="status">
        Loading {title.toLowerCase()}
      </span>
      <StatCardSkeleton />
    </div>
  );
}

/** Name, role and time zone of the workspace, beside the setup checklist. */
async function WorkspaceCard({ workspaceSlug }: { workspaceSlug: string }) {
  const { workspace, role } = await requireWorkspace(workspaceSlug);
  return (
    <Card>
      <CardHeader>
        <CardTitle as="h2" className="text-lg font-semibold">
          Workspace
        </CardTitle>
      </CardHeader>
      <CardContent>
        <dl className="flex flex-col gap-3 text-sm">
          <div className="flex flex-col gap-0.5">
            <dt className="text-xs text-muted">Name</dt>
            <dd className="font-medium wrap-anywhere text-text">{workspace.name}</dd>
          </div>
          <div className="flex flex-col gap-1">
            <dt className="text-xs text-muted">Your role</dt>
            <dd>
              <Badge variant="primary" className="capitalize">
                {role}
              </Badge>
            </dd>
          </div>
          <div className="flex flex-col gap-0.5">
            <dt className="text-xs text-muted">Time zone</dt>
            <dd className="wrap-anywhere text-text">{workspace.timezone}</dd>
          </div>
        </dl>
      </CardContent>
    </Card>
  );
}

/** The widgets of a workspace that has data: 4 stat cards, then a 2/3 + 1/3 grid. */
function DashboardWidgets({ workspaceSlug }: { workspaceSlug: string }) {
  return (
    <div className="flex flex-col gap-6">
      <section aria-label="Key numbers" className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Widget title="Scheduled posts" fallback={<StatFallback title="Scheduled posts" />}>
          <ScheduledPostsStat workspaceSlug={workspaceSlug} />
        </Widget>
        <Widget title="Published this week" fallback={<StatFallback title="Published this week" />}>
          <PublishedPostsStat workspaceSlug={workspaceSlug} />
        </Widget>
        <Widget title="Engagement rate" fallback={<StatFallback title="Engagement rate" />}>
          <EngagementStat workspaceSlug={workspaceSlug} />
        </Widget>
        <Widget title="Unread inbox" fallback={<StatFallback title="Unread inbox" />}>
          <UnreadInboxStat workspaceSlug={workspaceSlug} />
        </Widget>
      </section>

      <div className="grid items-start gap-6 lg:grid-cols-3">
        <div className="flex min-w-0 flex-col gap-6 lg:col-span-2">
          <Widget title="Upcoming posts" fallback={<WidgetSkeleton title="Upcoming posts" rows={4} />}>
            <UpcomingPosts workspaceSlug={workspaceSlug} />
          </Widget>
        </div>
        <div className="flex min-w-0 flex-col gap-6">
          <Widget title="Needs attention" fallback={<WidgetSkeleton title="Needs attention" />}>
            <NeedsAttention workspaceSlug={workspaceSlug} />
          </Widget>
          <Widget title="Account health" fallback={<WidgetSkeleton title="Account health" />}>
            <AccountHealth workspaceSlug={workspaceSlug} />
          </Widget>
        </div>
      </div>
    </div>
  );
}

/**
 * Decides what the dashboard shows: the setup checklist for a workspace without accounts
 * and posts, the widgets otherwise. When the counts cannot be read the widgets are shown,
 * and each one reports its own state.
 */
async function DashboardGate({ workspaceSlug }: { workspaceSlug: string }) {
  const { workspace, role } = await requireWorkspace(workspaceSlug);
  const progress = await getSetupProgress(workspace.slug);

  if (!isEmptyWorkspace(progress)) return <DashboardWidgets workspaceSlug={workspace.slug} />;

  return (
    <div className="grid items-start gap-6 lg:grid-cols-3">
      <div className="lg:col-span-2">
        <SetupChecklist workspaceSlug={workspace.slug} role={role} progress={progress} />
      </div>
      <WorkspaceCard workspaceSlug={workspace.slug} />
    </div>
  );
}

export function DashboardSkeleton() {
  return (
    <div aria-busy="true" className="flex flex-col gap-6">
      <span className="sr-only" role="status">
        Loading dashboard
      </span>
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {Array.from({ length: 4 }, (_, index) => (
          <StatCardSkeleton key={index} />
        ))}
      </div>
      <div className="grid gap-6 lg:grid-cols-3">
        <Skeleton className="h-72 rounded-card lg:col-span-2" />
        <Skeleton className="h-72 rounded-card" />
      </div>
    </div>
  );
}

/** Body of the dashboard page, below the page header. */
export function DashboardContent({ workspaceSlug }: { workspaceSlug: string }) {
  return (
    <WidgetErrorBoundary title="The dashboard">
      <Suspense fallback={<DashboardSkeleton />}>
        <DashboardGate workspaceSlug={workspaceSlug} />
      </Suspense>
    </WidgetErrorBoundary>
  );
}

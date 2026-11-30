import { CalendarClock, HeartHandshake, Inbox, Send } from "lucide-react";

import { routes } from "@/lib/constants/routes";
import { formatCompactNumber, formatNumber, formatPercent, formatRelativeTime } from "@/lib/utils/format";

import { toCountStat, toEngagementStat } from "../mappers";
import {
  countPostsPublishedSince,
  getDashboardSummary,
  getEngagementSummary,
} from "../queries";
import { StatCard } from "./stat-card";

/*
 * The four stat cards. Each one is its own async Server Component so it can stream in and
 * fail on its own (the page wraps each in a Suspense and an error boundary).
 */

type StatProps = { workspaceSlug: string };

const PUBLISHED_PERIOD_DAYS = 7;
const ENGAGEMENT_PERIOD_DAYS = 7;

export async function ScheduledPostsStat({ workspaceSlug }: StatProps) {
  const summary = await getDashboardSummary(workspaceSlug);
  const stat = toCountStat(summary.postsScheduled);
  const note =
    stat.missingReason ??
    (summary.nextScheduledAt
      ? `Next one ${formatRelativeTime(summary.nextScheduledAt, new Date())}.`
      : "Nothing is waiting to be published.");

  return (
    <StatCard
      label="Scheduled posts"
      value={stat.value === null ? null : formatCompactNumber(stat.value)}
      exactValue={formatNumber(stat.value)}
      note={note}
      icon={<CalendarClock />}
      href={routes.workspace(workspaceSlug).posts({ status: "scheduled" })}
      linkLabel="Open scheduled posts"
    />
  );
}

export async function PublishedPostsStat({ workspaceSlug }: StatProps) {
  const published = await countPostsPublishedSince(workspaceSlug, PUBLISHED_PERIOD_DAYS);

  return (
    <StatCard
      label="Published this week"
      value={formatCompactNumber(published)}
      exactValue={formatNumber(published)}
      note={`Posts published in the last ${PUBLISHED_PERIOD_DAYS} days.`}
      icon={<Send />}
      href={routes.workspace(workspaceSlug).posts({ status: "published" })}
      linkLabel="Open published posts"
    />
  );
}

export async function EngagementStat({ workspaceSlug }: StatProps) {
  const [engagement, summary] = await Promise.all([
    getEngagementSummary(workspaceSlug, ENGAGEMENT_PERIOD_DAYS),
    getDashboardSummary(workspaceSlug),
  ]);
  const stat = toEngagementStat(engagement, summary.accountsConnected);
  const days = engagement.daysReporting;

  return (
    <StatCard
      label="Engagement rate"
      value={stat.value === null ? null : formatPercent(stat.value)}
      note={
        stat.missingReason ??
        `Average of the daily account rates, from ${days} ${days === 1 ? "day" : "days"} with data in the last ${engagement.periodDays}.`
      }
      icon={<HeartHandshake />}
      href={routes.workspace(workspaceSlug).analytics()}
      linkLabel="Open analytics"
    />
  );
}

export async function UnreadInboxStat({ workspaceSlug }: StatProps) {
  const summary = await getDashboardSummary(workspaceSlug);
  const stat = toCountStat(summary.conversationsUnread);

  return (
    <StatCard
      label="Unread inbox"
      value={stat.value === null ? null : formatCompactNumber(stat.value)}
      exactValue={formatNumber(stat.value)}
      note={stat.missingReason ?? "Conversations with unread messages."}
      icon={<Inbox />}
      href={routes.workspace(workspaceSlug).inbox()}
      linkLabel="Open the inbox"
    />
  );
}

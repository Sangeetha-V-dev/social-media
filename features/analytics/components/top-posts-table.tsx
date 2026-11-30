import { FileText } from "lucide-react";
import Link from "next/link";

import { PlatformIcon, platformName } from "@/components/shared/platform-icon";
import { EmptyState } from "@/components/ui/empty-state";
import { Table, TableBody, TableCaption, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { routes } from "@/lib/constants/routes";
import { formatNumber, formatPercent } from "@/lib/utils/format";

import type { TopPostsDto } from "../types";

function formatDay(iso: string, timeZone: string): string {
  return new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeZone }).format(new Date(iso));
}

export type TopPostsTableProps = {
  workspaceSlug: string;
  timeZone: string;
  top: TopPostsDto;
  rangeLabel: string;
};

/** Posts published in the range, ranked by reported interactions. Post text is untrusted: rendered as text. */
export function TopPostsTable({ workspaceSlug, timeZone, top, rangeLabel }: TopPostsTableProps) {
  const workspaceRoutes = routes.workspace(workspaceSlug);

  if (top.posts.length === 0) {
    return (
      <EmptyState
        as="h3"
        icon={<FileText />}
        title="No measured posts in this range"
        description={
          top.unmeasuredCount > 0
            ? `${formatNumber(top.unmeasuredCount)} ${top.unmeasuredCount === 1 ? "post was" : "posts were"} published in this range, but the platform has not reported numbers for ${top.unmeasuredCount === 1 ? "it" : "them"} yet.`
            : "Posts published in this range appear here once the platform has reported numbers for them."
        }
      />
    );
  }

  return (
    <div className="flex flex-col gap-2">
      <Table>
        <TableCaption>Top posts, {rangeLabel}</TableCaption>
        <TableHeader>
          <TableRow>
            <TableHead>Post</TableHead>
            <TableHead>Account</TableHead>
            <TableHead>Published</TableHead>
            <TableHead className="text-right">Impressions</TableHead>
            <TableHead className="text-right">Views</TableHead>
            <TableHead className="text-right">Likes</TableHead>
            <TableHead className="text-right">Comments</TableHead>
            <TableHead className="text-right">Interactions</TableHead>
            <TableHead className="text-right">Engagement rate</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {top.posts.map((post) => (
            <TableRow key={post.variantId}>
              <TableCell label="Post" className="max-w-xs">
                <Link
                  href={workspaceRoutes.post(post.postId)}
                  className="font-medium wrap-anywhere text-primary underline-offset-4 hover:underline"
                >
                  {post.label}
                </Link>
              </TableCell>
              <TableCell label="Account">
                <span className="inline-flex items-center gap-2">
                  <PlatformIcon platform={post.platform} size="sm" decorative />
                  <span className="wrap-anywhere">{post.accountName || platformName(post.platform)}</span>
                </span>
              </TableCell>
              <TableCell label="Published" className="whitespace-nowrap">
                {formatDay(post.publishedAt, timeZone)}
              </TableCell>
              <TableCell label="Impressions" className="tabular-nums md:text-right">
                {formatNumber(post.metrics.impressions)}
              </TableCell>
              <TableCell label="Views" className="tabular-nums md:text-right">
                {formatNumber(post.metrics.views)}
              </TableCell>
              <TableCell label="Likes" className="tabular-nums md:text-right">
                {formatNumber(post.metrics.likes)}
              </TableCell>
              <TableCell label="Comments" className="tabular-nums md:text-right">
                {formatNumber(post.metrics.comments_count)}
              </TableCell>
              <TableCell label="Interactions" className="tabular-nums md:text-right">
                {formatNumber(post.interactions)}
              </TableCell>
              <TableCell label="Engagement rate" className="tabular-nums md:text-right">
                {formatPercent(post.engagementRate, { maximumFractionDigits: 2 })}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
      <p className="text-xs text-muted">
        Ranked by reported interactions, from each post’s newest numbers. “—” means the platform did not report the
        metric.
        {top.unmeasuredCount > 0
          ? ` ${formatNumber(top.unmeasuredCount)} more ${top.unmeasuredCount === 1 ? "post has" : "posts have"} no numbers yet.`
          : ""}
        {top.truncated ? " Only the newest 100 posts of the range were compared." : ""}
      </p>
    </div>
  );
}

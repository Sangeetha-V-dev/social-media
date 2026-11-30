import { CircleCheck } from "lucide-react";
import type { Route } from "next";
import Link from "next/link";

import { Badge, type BadgeVariant } from "@/components/ui/badge";
import { focusRing } from "@/components/ui/styles";
import { routes } from "@/lib/constants/routes";
import { cn } from "@/lib/utils/cn";
import { formatNumber } from "@/lib/utils/format";

import { getDashboardSummary, listAccountHealth, listFailedPosts } from "../queries";
import { WidgetCard, WidgetEmpty } from "./widget-card";

type AttentionItem = {
  id: string;
  title: string;
  description: string;
  href: Route;
  badge: { label: string; variant: BadgeVariant };
};

function plural(count: number, one: string, many: string): string {
  return `${formatNumber(count)} ${count === 1 ? one : many}`;
}

/**
 * What needs a person: failed posts, accounts to reconnect or about to expire, and items
 * waiting for approval. Only measured counts above zero produce a row.
 */
export async function NeedsAttention({ workspaceSlug }: { workspaceSlug: string }) {
  const [summary, failedPosts, accounts] = await Promise.all([
    getDashboardSummary(workspaceSlug),
    listFailedPosts(workspaceSlug, 3),
    listAccountHealth(workspaceSlug),
  ]);
  const workspaceRoutes = routes.workspace(workspaceSlug);
  const items: AttentionItem[] = [];

  for (const post of failedPosts) {
    items.push({
      id: `post-${post.id}`,
      title: post.label,
      description:
        post.status === "partially_published"
          ? "Published on some accounts and failed on others."
          : "Could not be published.",
      href: workspaceRoutes.post(post.id),
      badge:
        post.status === "partially_published"
          ? { label: "Partly failed", variant: "warning" }
          : { label: "Failed", variant: "danger" },
    });
  }
  const moreFailed = (summary.postsFailed ?? 0) - failedPosts.length;
  if (moreFailed > 0) {
    items.push({
      id: "more-failed",
      title: `${plural(moreFailed, "more post", "more posts")} with a failure`,
      description: "Open the failed posts to see each one.",
      href: workspaceRoutes.posts({ status: "failed" }),
      badge: { label: "Failed", variant: "danger" },
    });
  }

  for (const account of accounts) {
    if (account.status === "active") continue;
    items.push({
      id: `account-${account.id}`,
      title: account.displayName,
      description:
        account.status === "needs_reauth"
          ? "Reconnect this account: its access is no longer valid."
          : account.status === "expiring_soon"
            ? "Access expires soon. Reconnect it before it does."
            : "The connection reports an error.",
      href: workspaceRoutes.accounts(),
      badge:
        account.status === "expiring_soon"
          ? { label: "Expiring", variant: "warning" }
          : { label: "Reconnect", variant: "danger" },
    });
  }

  if (summary.postsPendingApproval !== null && summary.postsPendingApproval > 0) {
    items.push({
      id: "post-approvals",
      title: `${plural(summary.postsPendingApproval, "post is", "posts are")} waiting for approval`,
      description: "Review them so they can be scheduled.",
      href: workspaceRoutes.posts({ status: "pending_approval" }),
      badge: { label: "Approval", variant: "warning" },
    });
  }
  if (summary.aiRepliesPendingApproval !== null && summary.aiRepliesPendingApproval > 0) {
    items.push({
      id: "reply-approvals",
      title: `${plural(summary.aiRepliesPendingApproval, "AI reply is", "AI replies are")} waiting for approval`,
      description: "Nothing is sent until a person approves it.",
      href: workspaceRoutes.comments(),
      badge: { label: "Approval", variant: "warning" },
    });
  }
  if (summary.variantsNeedingVerification !== null && summary.variantsNeedingVerification > 0) {
    items.push({
      id: "verification",
      title: `${plural(summary.variantsNeedingVerification, "post needs", "posts need")} a manual check`,
      description: "The platform did not confirm whether they were published.",
      href: workspaceRoutes.posts(),
      badge: { label: "Check", variant: "info" },
    });
  }

  return (
    <WidgetCard title="Needs attention">
      {items.length === 0 ? (
        <WidgetEmpty
          icon={<CircleCheck />}
          title="Nothing needs attention"
          description="No failed posts, no accounts to reconnect and nothing waiting for approval."
        />
      ) : (
        <ul className="flex flex-col divide-y divide-border">
          {items.map((item) => (
            <li key={item.id} className="relative flex items-start justify-between gap-3 py-3 first:pt-0 last:pb-0">
              <div className="flex min-w-0 flex-col gap-0.5">
                <Link
                  href={item.href}
                  className={cn(
                    "rounded-control text-sm font-medium wrap-anywhere text-text hover:underline",
                    focusRing,
                  )}
                >
                  {item.title}
                </Link>
                <p className="text-xs text-muted">{item.description}</p>
              </div>
              <Badge variant={item.badge.variant} className="shrink-0">
                {item.badge.label}
              </Badge>
            </li>
          ))}
        </ul>
      )}
    </WidgetCard>
  );
}

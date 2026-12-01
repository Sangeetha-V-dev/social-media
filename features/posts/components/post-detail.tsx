import { ExternalLink } from "lucide-react";
import type { ReactNode } from "react";

import { PlatformIcon, platformName } from "@/components/shared/platform-icon";
import { StatusBadge } from "@/components/shared/status-badge";
import { Badge, type BadgeVariant } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { MediaThumb } from "@/features/media/components/media-thumb";
import { formatInTimeZone, formatWithZone } from "@/lib/utils/timezone";

import type { PostDto, VariantStatus } from "../types";

export type PostDetailProps = {
  post: PostDto;
  /** Workspace time zone: every time on this page is shown in it. */
  timezone: string;
};

/** Publishing status of one target. Text and colour together; this is not the post status map. */
const VARIANT_STATUS: Record<VariantStatus, { label: string; variant: BadgeVariant }> = {
  pending: { label: "Not scheduled", variant: "neutral" },
  scheduled: { label: "Scheduled", variant: "primary" },
  publishing: { label: "Publishing", variant: "info" },
  published: { label: "Published", variant: "success" },
  failed: { label: "Failed", variant: "danger" },
  cancelled: { label: "Cancelled", variant: "neutral" },
  needs_verification: { label: "Needs checking", variant: "warning" },
};

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-0.5">
      <dt className="text-xs text-muted">{label}</dt>
      <dd className="text-sm text-text">{children}</dd>
    </div>
  );
}

/** Summary of a post and its targets, one card per account with its own status and result. */
export function PostDetail({ post, timezone }: PostDetailProps) {
  const sharedMedia = post.media.filter((item) => item.variantAccountId === null);

  return (
    <div className="grid gap-6 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
      <Card>
        <CardHeader>
          <CardTitle as="h2">Summary</CardTitle>
          <StatusBadge domain="post" status={post.status} />
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          {post.rejection ? (
            <section
              aria-labelledby="rejection-heading"
              className="flex flex-col gap-1 rounded-control border border-warning bg-warning-soft px-3 py-2"
            >
              <h3 id="rejection-heading" className="text-sm font-semibold text-text">
                Sent back for changes
              </h3>
              {/* Written by a member: plain text only. */}
              <p className="text-sm wrap-anywhere whitespace-pre-wrap text-text">{post.rejection.reason}</p>
              {post.rejection.by?.name || post.rejection.at ? (
                <p className="text-xs text-muted">
                  {post.rejection.by?.name ? `By ${post.rejection.by.name}` : "Sent back"}
                  {post.rejection.at ? ` on ${formatInTimeZone(new Date(post.rejection.at), timezone)}` : ""}
                </p>
              ) : null}
            </section>
          ) : null}

          {post.content.trim().length > 0 ? (
            <p className="text-sm wrap-anywhere whitespace-pre-wrap text-text">{post.content}</p>
          ) : (
            <p className="text-sm text-muted">This post has no shared text.</p>
          )}

          {post.linkUrl ? (
            <p className="text-sm wrap-anywhere text-muted">
              <span className="font-medium text-text">Link: </span>
              {post.linkUrl}
            </p>
          ) : null}

          {sharedMedia.length > 0 ? (
            <ul aria-label="Attached media" className="grid grid-cols-3 gap-2">
              {sharedMedia.map((item) => (
                <li key={item.id} className="flex flex-col gap-1">
                  <MediaThumb kind={item.kind} previewUrl={item.previewUrl} alt={item.altText ?? item.fileName} />
                  <span className="truncate text-xs text-muted" title={item.fileName}>
                    {item.fileName}
                  </span>
                </li>
              ))}
            </ul>
          ) : null}

          <dl className="grid grid-cols-2 gap-x-4 gap-y-3 border-t border-border pt-4">
            <Fact label="Author">{post.isOwn ? "You" : (post.author?.name ?? "Former member")}</Fact>
            <Fact label="Created">{formatInTimeZone(new Date(post.createdAt), timezone)}</Fact>
            <Fact label="Last changed">{formatInTimeZone(new Date(post.updatedAt), timezone)}</Fact>
            {post.scheduledAt ? (
              <Fact label={post.status === "pending_approval" ? "Requested time" : "Planned time"}>
                {formatWithZone(new Date(post.scheduledAt), timezone)}
              </Fact>
            ) : null}
            {post.approvedAt ? (
              <Fact label="Approved">
                {formatInTimeZone(new Date(post.approvedAt), timezone)}
                {post.approvedBy?.name ? ` by ${post.approvedBy.name}` : ""}
              </Fact>
            ) : null}
            {post.publishedAt ? (
              <Fact label="Published">{formatInTimeZone(new Date(post.publishedAt), timezone)}</Fact>
            ) : null}
            {post.campaignLabel ? <Fact label="Campaign">{post.campaignLabel}</Fact> : null}
            {post.source !== "manual" ? (
              <Fact label="Started from">{post.source === "ai" ? "AI suggestion" : "Automation"}</Fact>
            ) : null}
          </dl>
        </CardContent>
      </Card>

      <section aria-labelledby="targets-heading" className="flex flex-col gap-3">
        <h2 id="targets-heading" className="text-lg font-semibold text-text">
          Targets
        </h2>
        {post.variants.length === 0 ? (
          <p className="rounded-card border border-dashed border-border-strong px-4 py-8 text-center text-sm text-muted">
            No account is selected for this post yet.
          </p>
        ) : (
          <ul className="flex flex-col gap-3">
            {post.variants.map((variant) => {
              const status = VARIANT_STATUS[variant.status];
              const title = typeof variant.platformOptions.title === "string" ? variant.platformOptions.title : null;
              return (
                <li key={variant.id}>
                  <Card>
                    <CardHeader>
                      <div className="flex min-w-0 items-center gap-2">
                        <PlatformIcon platform={variant.platform} decorative />
                        <CardTitle as="h3" className="min-w-0 truncate">
                          {platformName(variant.platform)} · {variant.account?.displayName ?? "Account no longer available"}
                        </CardTitle>
                      </div>
                      <Badge variant={status.variant}>{status.label}</Badge>
                    </CardHeader>
                    <CardContent className="flex flex-col gap-3">
                      {title ? <p className="text-sm font-semibold wrap-anywhere text-text">{title}</p> : null}
                      {variant.content !== null ? (
                        <p className="text-sm wrap-anywhere whitespace-pre-wrap text-text">{variant.content}</p>
                      ) : (
                        <p className="text-sm text-muted">Uses the shared text.</p>
                      )}

                      {variant.status === "failed" || variant.status === "needs_verification" ? (
                        <p role="status" className="rounded-control border border-danger bg-danger-soft px-3 py-2 text-sm text-text">
                          {variant.errorMessage ?? "The platform gave no reason."}
                        </p>
                      ) : null}

                      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted">
                        {variant.publishedAt ? (
                          <span>Published {formatInTimeZone(new Date(variant.publishedAt), timezone)}</span>
                        ) : null}
                        {variant.externalPostUrl && /^https?:\/\//i.test(variant.externalPostUrl) ? (
                          <a
                            href={variant.externalPostUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex min-h-6 items-center gap-1 rounded-xs text-primary underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
                          >
                            View on {platformName(variant.platform)}
                            <ExternalLink aria-hidden="true" className="size-3.5" />
                            <span className="sr-only">(opens in a new tab)</span>
                          </a>
                        ) : null}
                        {variant.account && variant.account.status !== "active" ? (
                          variant.account.status === "error" ? (
                            <Badge variant="danger">Account error</Badge>
                          ) : (
                            <StatusBadge domain="social_account" status={variant.account.status} />
                          )
                        ) : null}
                      </div>
                    </CardContent>
                  </Card>
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </div>
  );
}

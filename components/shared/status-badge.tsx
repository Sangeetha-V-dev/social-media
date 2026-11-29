import { LoaderCircle } from "lucide-react";

import { Badge, type BadgeVariant } from "@/components/ui/badge";

/*
 * The single place where a domain status becomes a colour and a label
 * (docs/UI_UX_GUIDELINES.md section 7). Do not map statuses anywhere else.
 */

type StatusStyle = { label: string; variant: BadgeVariant; busy?: boolean };

export const STATUS_STYLES = {
  post: {
    draft: { label: "Draft", variant: "neutral" },
    pending_approval: { label: "Pending approval", variant: "warning" },
    approved: { label: "Approved", variant: "info" },
    scheduled: { label: "Scheduled", variant: "primary" },
    publishing: { label: "Publishing", variant: "info", busy: true },
    published: { label: "Published", variant: "success" },
    partially_published: { label: "Partially published", variant: "warning" },
    failed: { label: "Failed", variant: "danger" },
    cancelled: { label: "Cancelled", variant: "neutral" },
  },
  social_account: {
    active: { label: "Active", variant: "success" },
    expiring_soon: { label: "Expiring soon", variant: "warning" },
    needs_reauth: { label: "Needs reconnecting", variant: "danger" },
    disconnected: { label: "Disconnected", variant: "neutral" },
  },
  automation: {
    active: { label: "Active", variant: "success" },
    paused: { label: "Paused", variant: "neutral" },
    error: { label: "Error", variant: "danger" },
  },
  ai_reply: {
    pending_approval: { label: "Pending approval", variant: "warning" },
    approved: { label: "Approved", variant: "info" },
    sent: { label: "Sent", variant: "success" },
    rejected: { label: "Rejected", variant: "neutral" },
  },
} as const satisfies Record<string, Record<string, StatusStyle>>;

export type StatusDomain = keyof typeof STATUS_STYLES;
export type PostStatus = keyof (typeof STATUS_STYLES)["post"];
export type SocialAccountStatus = keyof (typeof STATUS_STYLES)["social_account"];
export type AutomationStatus = keyof (typeof STATUS_STYLES)["automation"];
export type AiReplyStatus = keyof (typeof STATUS_STYLES)["ai_reply"];

export type StatusBadgeProps = { className?: string } & (
  | { domain: "post"; status: PostStatus }
  | { domain: "social_account"; status: SocialAccountStatus }
  | { domain: "automation"; status: AutomationStatus }
  | { domain: "ai_reply"; status: AiReplyStatus }
);

/** Status of a post, social account, automation or AI reply: colour and text together. */
export function StatusBadge({ domain, status, className }: StatusBadgeProps) {
  const styles: Record<string, StatusStyle> = STATUS_STYLES[domain];
  const style = styles[status];
  // Reached only if the database gains a status this map does not know yet: show it rather than nothing.
  if (!style) return <Badge className={className}>{status}</Badge>;

  return (
    <Badge variant={style.variant} className={className}>
      {style.busy ? (
        <LoaderCircle aria-hidden="true" className="size-3 motion-safe:animate-spin" />
      ) : null}
      {style.label}
    </Badge>
  );
}

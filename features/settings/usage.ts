import type { ProgressBarVariant } from "@/components/ui/progress-bar";
import { formatNumber } from "@/lib/utils/format";

/** Pure helpers for the plan usage display. Client-safe. */

export const USAGE_METRICS = [
  "members",
  "social_accounts",
  "scheduled_posts",
  "ai_credits",
  "automations",
  "storage_bytes",
] as const;

export type UsageMetric = (typeof USAGE_METRICS)[number];

export const USAGE_METRIC_LABELS: Readonly<Record<UsageMetric, { label: string; note: string }>> = {
  members: { label: "Team members", note: "Members and pending invitations." },
  social_accounts: { label: "Connected accounts", note: "Accounts that are not disconnected." },
  scheduled_posts: { label: "Scheduled posts", note: "This calendar month (UTC)." },
  ai_credits: { label: "AI credits", note: "This calendar month (UTC)." },
  automations: { label: "Automations", note: "Workflows in this workspace." },
  storage_bytes: { label: "Media storage", note: "Files in the media library." },
};

const BYTES_PER_MB = 1024 * 1024;
const BYTES_PER_GB = 1024 * BYTES_PER_MB;

/** `1536 MB` → `1.5 GB`; below 1 GB in MB; below 1 MB as `Less than 1 MB`; zero as `0 MB`. */
export function formatStorage(bytes: number): string {
  if (bytes <= 0) return "0 MB";
  if (bytes < BYTES_PER_MB) return "Less than 1 MB";
  if (bytes < BYTES_PER_GB) return `${formatNumber(Math.round(bytes / BYTES_PER_MB))} MB`;
  const gigabytes = Math.round((bytes / BYTES_PER_GB) * 10) / 10;
  return `${formatNumber(gigabytes)} GB`;
}

export function formatUsageAmount(metric: UsageMetric, amount: number): string {
  return metric === "storage_bytes" ? formatStorage(amount) : formatNumber(amount);
}

/** `3 of 15`, `120 MB of 10 GB`, or `3 (no limit)` when the plan sets none. */
export function formatUsageText(metric: UsageMetric, used: number, limit: number | null): string {
  const usedText = formatUsageAmount(metric, used);
  return limit === null ? `${usedText} (no limit)` : `${usedText} of ${formatUsageAmount(metric, limit)}`;
}

/** Colour of the bar: red at the limit, amber from 80%, otherwise the primary colour. */
export function usageVariant(used: number, limit: number): ProgressBarVariant {
  if (limit <= 0 || used >= limit) return "danger";
  return used / limit >= 0.8 ? "warning" : "primary";
}

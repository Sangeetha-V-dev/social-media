import type { TargetKey } from "@/lib/prediction";
import { formatNumber, formatPercent, MISSING_VALUE } from "@/lib/utils/format";

/** A value of one prediction target in its own unit. Missing → "—". Pure and client-safe. */
export function formatTargetValue(key: TargetKey, value: number | null | undefined): string {
  if (key === "engagement_rate") return formatPercent(value, { maximumFractionDigits: 2 });
  return formatNumber(value === null || value === undefined ? value : Math.round(value * 10) / 10);
}

export function formatTargetRange(key: TargetKey, low: number | null, high: number | null): string {
  if (low === null || high === null) return MISSING_VALUE;
  return `${formatTargetValue(key, low)} – ${formatTargetValue(key, high)}`;
}

export function formatDateTime(iso: string, timeZone: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return MISSING_VALUE;
  return new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeStyle: "short", timeZone }).format(date);
}

export function formatHour(hour: number): string {
  return `${String(hour).padStart(2, "0")}:00`;
}

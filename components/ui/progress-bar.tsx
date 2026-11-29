import { cn } from "@/lib/utils/cn";

export type ProgressBarVariant = "primary" | "success" | "warning" | "danger";

const VARIANTS: Record<ProgressBarVariant, string> = {
  primary: "bg-primary",
  success: "bg-success",
  warning: "bg-warning",
  danger: "bg-danger",
};

export type ProgressBarProps = {
  /** Current value. `null` means the amount of work is not known yet. */
  value: number | null;
  max?: number;
  /** Visible label and accessible name, for example "Uploading video" or "Posts this month". */
  label: string;
  /** Text shown on the right, for example "42 of 100". Defaults to a percentage. */
  valueText?: string;
  variant?: ProgressBarVariant;
  className?: string;
};

/** Progress of an upload or use of a plan limit. */
export function ProgressBar({
  value,
  max = 100,
  label,
  valueText,
  variant = "primary",
  className,
}: ProgressBarProps) {
  const safeMax = max > 0 ? max : 100;
  const clamped = value === null ? null : Math.min(Math.max(value, 0), safeMax);
  const percent = clamped === null ? null : Math.round((clamped / safeMax) * 100);
  const text = valueText ?? (percent === null ? undefined : `${percent}%`);

  return (
    <div className={cn("flex flex-col gap-1.5", className)}>
      <div className="flex items-baseline justify-between gap-4 text-xs">
        <span className="min-w-0 truncate font-medium text-text">{label}</span>
        {text ? <span className="shrink-0 text-muted tabular-nums">{text}</span> : null}
      </div>
      <div
        role="progressbar"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={safeMax}
        aria-valuenow={clamped ?? undefined}
        aria-valuetext={text}
        className="h-2 w-full overflow-hidden rounded-full border border-border bg-surface-2"
      >
        <div
          className={cn(
            "h-full rounded-full motion-safe:transition-[width] motion-safe:duration-200",
            VARIANTS[variant],
            percent === null && "w-1/3 motion-safe:animate-pulse",
          )}
          // The width is a runtime number; a utility class cannot express it.
          style={percent === null ? undefined : { width: `${percent}%` }}
        />
      </div>
    </div>
  );
}

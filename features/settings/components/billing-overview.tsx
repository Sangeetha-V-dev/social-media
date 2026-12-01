import { Info } from "lucide-react";
import Link from "next/link";

import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { ProgressBar } from "@/components/ui/progress-bar";
import { routes } from "@/lib/constants/routes";
import { MISSING_VALUE } from "@/lib/utils/format";

import type { BillingOverviewDto, PlanUsageDto } from "../types";
import { formatUsageAmount, formatUsageText, USAGE_METRIC_LABELS, usageVariant } from "../usage";

function UsageRow({ usage }: { usage: PlanUsageDto }) {
  const { label, note } = USAGE_METRIC_LABELS[usage.metric];

  if (usage.used === null) {
    return (
      <li className="flex flex-col gap-1">
        <div className="flex items-baseline justify-between gap-4 text-xs">
          <span className="font-medium text-text">{label}</span>
          <span className="text-muted">
            <span aria-hidden="true">{MISSING_VALUE}</span>
            <span className="sr-only">No data</span>
          </span>
        </div>
        <p className="text-xs text-muted">The usage could not be read. Reload the page to try again.</p>
      </li>
    );
  }

  if (usage.limit === null) {
    return (
      <li className="flex flex-col gap-1">
        <div className="flex items-baseline justify-between gap-4 text-xs">
          <span className="font-medium text-text">{label}</span>
          <span className="text-muted tabular-nums">{formatUsageText(usage.metric, usage.used, null)}</span>
        </div>
        <p className="text-xs text-muted">{note} This plan sets no limit.</p>
      </li>
    );
  }

  const reached = usage.used >= usage.limit;
  return (
    <li className="flex flex-col gap-1">
      <ProgressBar
        label={label}
        value={usage.used}
        max={usage.limit}
        valueText={formatUsageText(usage.metric, usage.used, usage.limit)}
        variant={usageVariant(usage.used, usage.limit)}
      />
      <p className="text-xs text-muted">
        {note}
        {reached ? (
          <span className="font-medium text-danger">
            {" "}
            The limit of {formatUsageAmount(usage.metric, usage.limit)} is reached.
          </span>
        ) : null}
      </p>
    </li>
  );
}

/** Plan name, each limit against the current usage, and an honest note about billing. */
export function BillingOverview({ overview }: { overview: BillingOverviewDto }) {
  return (
    <>
      <Card>
        <CardHeader className="items-center">
          <CardTitle as="h2">Current plan</CardTitle>
          {overview.plan ? <Badge variant="primary">{overview.plan.name}</Badge> : null}
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          {overview.plan ? (
            overview.plan.description ? (
              <p className="text-sm text-muted">{overview.plan.description}</p>
            ) : null
          ) : (
            <p role="alert" className="text-sm text-danger">
              The plan of this workspace could not be read. Reload the page to try again.
            </p>
          )}
          <div className="flex items-start gap-2 rounded-control border border-border bg-surface-2 px-3 py-2 text-sm text-text">
            <Info aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-muted" />
            <p className="min-w-0">
              Billing is not connected yet: there is no checkout, no invoice and nothing is charged.{" "}
              {overview.canManage
                ? "As the owner you will be able to change the plan here once billing is available."
                : "Only the workspace owner will be able to change the plan."}
            </p>
          </div>
          <div>
            <Link href={routes.pricing()} className={buttonVariants({ variant: "link" })}>
              Compare plans
            </Link>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle as="h2">Usage</CardTitle>
        </CardHeader>
        <CardContent>
          <ul className="flex flex-col gap-5">
            {overview.usage.map((usage) => (
              <UsageRow key={usage.metric} usage={usage} />
            ))}
          </ul>
        </CardContent>
      </Card>
    </>
  );
}

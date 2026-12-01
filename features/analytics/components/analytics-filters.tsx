import Link from "next/link";

import { FilterBar } from "@/components/shared/filter-bar";
import { platformName } from "@/components/shared/platform-icon";
import { Button, buttonVariants } from "@/components/ui/button";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { routes } from "@/lib/constants/routes";
import { cn } from "@/lib/utils/cn";

import { analyticsPageQuery, presetRange, RANGE_PRESET_DAYS } from "../schemas";
import type { AnalyticsAccountDto, AnalyticsRange } from "../types";

export type AnalyticsFiltersProps = {
  workspaceSlug: string;
  range: AnalyticsRange;
  accountIds: readonly string[];
  accounts: readonly AnalyticsAccountDto[];
  /** Today (UTC), `YYYY-MM-DD`: the last day that can be chosen. */
  today: string;
  /** For the preset links. Passed in so the component has no hidden clock. */
  now: Date;
};

/**
 * Date range and account filter. A plain GET form: it works without JavaScript, with the
 * keyboard, and the chosen filter is in the address, so it can be shared and bookmarked.
 */
export function AnalyticsFilters({ workspaceSlug, range, accountIds, accounts, today, now }: AnalyticsFiltersProps) {
  const workspaceRoutes = routes.workspace(workspaceSlug);
  const selected = accountIds.join(",");
  // A selection of several accounts (from a shared link) is kept as one option.
  const isMulti = accountIds.length > 1;

  return (
    <div className="flex flex-col gap-3">
      <form method="get" action={workspaceRoutes.analytics()}>
        <FilterBar label="Filter analytics">
          <Field label="From">
            <Input type="date" name="from" defaultValue={range.from} max={today} required className="w-40" />
          </Field>
          <Field label="To">
            <Input type="date" name="to" defaultValue={range.to} max={today} required className="w-40" />
          </Field>
          <Field label="Account" className="min-w-48">
            <Select name="accounts" defaultValue={selected}>
              <option value="">All accounts</option>
              {isMulti ? <option value={selected}>{accountIds.length} selected accounts</option> : null}
              {accounts.map((account) => (
                <option key={account.id} value={account.id}>
                  {account.displayName} ({platformName(account.platform)})
                </option>
              ))}
            </Select>
          </Field>
          <Button type="submit" variant="primary">
            Apply
          </Button>
        </FilterBar>
      </form>

      <nav aria-label="Quick date ranges" className="flex flex-wrap items-center gap-2 text-sm">
        <span className="text-muted">Quick ranges:</span>
        {RANGE_PRESET_DAYS.map((days) => {
          const preset = presetRange(days, now);
          const current = preset.from === range.from && preset.to === range.to;
          return (
            <Link
              key={days}
              href={workspaceRoutes.analytics(analyticsPageQuery(preset, accountIds))}
              aria-current={current ? "true" : undefined}
              className={cn(buttonVariants({ variant: current ? "secondary" : "ghost", size: "sm" }))}
            >
              Last {days} days
            </Link>
          );
        })}
      </nav>
    </div>
  );
}

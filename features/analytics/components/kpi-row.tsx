import { Sparkline } from "@/components/charts/sparkline";
import { Card, CardContent } from "@/components/ui/card";
import { formatNumber, formatPercent, isMissing, MISSING_VALUE } from "@/lib/utils/format";

import type { KpiDto } from "../types";

function formatKpi(kpi: KpiDto): string {
  return kpi.format === "percent" ? formatPercent(kpi.value, { maximumFractionDigits: 2 }) : formatNumber(kpi.value);
}

/** Stat cards. A metric no platform reported shows "—" and says so; it is never shown as 0. */
export function KpiRow({ kpis, rangeLabel, days }: { kpis: readonly KpiDto[]; rangeLabel: string; days: readonly string[] }) {
  return (
    <ul aria-label="Key numbers" className="grid grid-cols-2 gap-3 lg:grid-cols-3 2xl:grid-cols-6">
      {kpis.map((kpi, index) => {
        const missing = isMissing(kpi.value);
        return (
          <li key={kpi.id} data-kpi={kpi.id}>
            <Card className="h-full">
              <CardContent className="flex h-full flex-col gap-1 p-4 sm:p-4">
                <p className="text-sm font-medium text-muted">{kpi.label}</p>
                <p className="text-2xl font-semibold tracking-tight text-text tabular-nums">
                  {missing ? (
                    <>
                      <span aria-hidden="true">{MISSING_VALUE}</span>
                      <span className="sr-only">Not reported</span>
                    </>
                  ) : (
                    formatKpi(kpi)
                  )}
                </p>
                <p className="text-xs text-muted">{missing ? "No platform reported this for the selection." : kpi.basis}</p>
                <div className="mt-auto pt-2">
                  <Sparkline
                    label={`${kpi.label}, ${rangeLabel}`}
                    values={kpi.trend}
                    categories={[...days]}
                    valueFormat={kpi.format === "percent" ? "percent" : "number"}
                    colorIndex={index}
                  />
                </div>
              </CardContent>
            </Card>
          </li>
        );
      })}
    </ul>
  );
}

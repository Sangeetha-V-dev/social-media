import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { formatInTimeZone } from "@/lib/utils/timezone";

import type { PublisherHealthDto } from "../types";

export type PublisherHealthProps = {
  health: PublisherHealthDto;
  timezone: string;
};

function Fact({ label, value, hint }: { label: string; value: number; hint: string }) {
  return (
    <div className="flex flex-col gap-0.5">
      <dt className="text-xs text-muted">{label}</dt>
      <dd className="text-lg font-semibold text-text tabular-nums">{value.toLocaleString("en-US")}</dd>
      <dd className="text-xs text-muted">{hint}</dd>
    </div>
  );
}

/** Queue depth, stuck jobs and the last run of the publisher. Shown to owners and admins. */
export function PublisherHealth({ health, timezone }: PublisherHealthProps) {
  const time = (iso: string) => formatInTimeZone(new Date(iso), timezone, { timeStyle: "medium" });
  const problem = health.stale || health.stuck > 0 || health.lastRun?.status === "failed";

  return (
    <Card>
      <CardHeader>
        <CardTitle as="h2">Publisher health</CardTitle>
        <Badge variant={problem ? "warning" : "success"}>{problem ? "Needs a look" : "Running normally"}</Badge>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <p className="text-sm text-text">
          {health.lastRun === null
            ? "The publisher has not run yet in this environment."
            : health.lastRun.lastSucceededAt
              ? `Last successful run: ${time(health.lastRun.lastSucceededAt)}.`
              : "The publisher has not finished a run successfully yet."}
          {health.lastRun?.status === "failed" ? " The most recent run ended with an error." : ""}
          {health.stale && health.lastRun !== null ? " It normally runs every minute, so posts may go out late." : ""}
        </p>
        <dl className="grid grid-cols-2 gap-4 sm:grid-cols-5">
          <Fact label="Due now" value={health.dueNow} hint="waiting for the next run" />
          <Fact label="Waiting" value={health.waiting} hint="planned or between retries" />
          <Fact label="Stuck" value={health.stuck} hint="will be checked and recovered" />
          <Fact label="Need checking" value={health.needsVerification} hint="outcome unknown" />
          <Fact label="Failed (24 h)" value={health.failedLast24h} hint="in this workspace" />
        </dl>
        <p className="text-xs text-muted">Checked {time(health.checkedAt)} ({timezone}).</p>
      </CardContent>
    </Card>
  );
}

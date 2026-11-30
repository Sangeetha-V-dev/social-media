"use client";

import { RouteError } from "@/features/workspaces/components/route-error";

export default function AutomationError({ error, retry }: { error: unknown; retry: () => void }) {
  return <RouteError error={error} retry={retry} title="The workflow could not be loaded" />;
}

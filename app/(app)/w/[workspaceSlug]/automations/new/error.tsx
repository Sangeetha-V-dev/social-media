"use client";

import { RouteError } from "@/features/workspaces/components/route-error";

export default function NewAutomationError({ error, retry }: { error: unknown; retry: () => void }) {
  return <RouteError error={error} retry={retry} title="The workflow builder could not be loaded" />;
}

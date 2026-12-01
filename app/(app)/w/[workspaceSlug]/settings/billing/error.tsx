"use client";

import { RouteError } from "@/features/workspaces/components/route-error";

export default function BillingSettingsError({ error, retry }: { error: unknown; retry: () => void }) {
  return <RouteError error={error} retry={retry} title="The plan and usage could not be loaded" />;
}

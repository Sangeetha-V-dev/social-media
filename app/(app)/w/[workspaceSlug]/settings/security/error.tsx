"use client";

import { RouteError } from "@/features/workspaces/components/route-error";

export default function SecuritySettingsError({ error, retry }: { error: unknown; retry: () => void }) {
  return <RouteError error={error} retry={retry} title="The security settings could not be loaded" />;
}

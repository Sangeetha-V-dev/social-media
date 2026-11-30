"use client";

import { RouteError } from "@/features/workspaces/components/route-error";

export default function OnboardingError({ error, retry }: { error: unknown; retry: () => void }) {
  return (
    <RouteError
      error={error}
      retry={retry}
      title="Workspace setup could not be loaded"
      frame="main"
    />
  );
}

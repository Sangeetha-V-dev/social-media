"use client";

import { RouteError } from "@/features/workspaces/components/route-error";

export default function WorkspacesError({ error, retry }: { error: unknown; retry: () => void }) {
  return (
    <RouteError
      error={error}
      retry={retry}
      title="Your workspaces could not be loaded"
      frame="main"
    />
  );
}

"use client";

import { RouteError } from "@/features/workspaces/components/route-error";

export default function InviteError({ error, retry }: { error: unknown; retry: () => void }) {
  return (
    <RouteError
      error={error}
      retry={retry}
      title="The invitation could not be loaded"
      frame="main"
    />
  );
}

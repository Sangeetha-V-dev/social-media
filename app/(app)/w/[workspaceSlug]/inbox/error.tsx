"use client";

import { RouteError } from "@/features/workspaces/components/route-error";

export default function InboxError({ error, retry }: { error: unknown; retry: () => void }) {
  return <RouteError error={error} retry={retry} title="The inbox could not be loaded" />;
}

"use client";

import { RouteError } from "@/features/workspaces/components/route-error";

export default function AIStudioError({ error, retry }: { error: unknown; retry: () => void }) {
  return <RouteError error={error} retry={retry} title="The AI Studio could not be loaded" />;
}

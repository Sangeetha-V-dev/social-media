"use client";

import { RouteError } from "@/features/workspaces/components/route-error";

export default function CreateError({ error, retry }: { error: unknown; retry: () => void }) {
  return <RouteError error={error} retry={retry} title="The composer could not be loaded" />;
}

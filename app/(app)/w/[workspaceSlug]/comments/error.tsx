"use client";

import { RouteError } from "@/features/workspaces/components/route-error";

export default function CommentsError({ error, retry }: { error: unknown; retry: () => void }) {
  return <RouteError error={error} retry={retry} title="The comments could not be loaded" />;
}

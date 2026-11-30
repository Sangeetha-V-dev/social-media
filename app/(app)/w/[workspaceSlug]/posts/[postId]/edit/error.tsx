"use client";

import { RouteError } from "@/features/workspaces/components/route-error";

export default function EditPostError({ error, retry }: { error: unknown; retry: () => void }) {
  return <RouteError error={error} retry={retry} title="The post could not be opened for editing" />;
}

"use client";

import { RouteError } from "@/features/workspaces/components/route-error";

export default function ConversationError({ error, retry }: { error: unknown; retry: () => void }) {
  return <RouteError error={error} retry={retry} title="The conversation could not be loaded" />;
}

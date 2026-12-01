"use client";

import { RouteError } from "@/features/workspaces/components/route-error";

export default function NotificationsError({ error, retry }: { error: unknown; retry: () => void }) {
  return <RouteError error={error} retry={retry} title="Your notifications could not be loaded" />;
}

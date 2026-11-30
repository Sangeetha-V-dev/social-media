"use client";

import { RouteError } from "@/features/workspaces/components/route-error";

export default function NotificationSettingsError({ error, retry }: { error: unknown; retry: () => void }) {
  return <RouteError error={error} retry={retry} title="Your notification preferences could not be loaded" />;
}

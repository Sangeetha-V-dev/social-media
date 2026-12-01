"use client";

import { RouteError } from "@/features/workspaces/components/route-error";

export default function ProfileSettingsError({
  error,
  retry,
}: {
  error: unknown;
  retry: () => void;
}) {
  return <RouteError error={error} retry={retry} title="Your profile could not be loaded" />;
}

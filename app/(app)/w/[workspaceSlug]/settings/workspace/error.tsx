"use client";

import { RouteError } from "@/features/workspaces/components/route-error";

export default function WorkspaceSettingsError({
  error,
  retry,
}: {
  error: unknown;
  retry: () => void;
}) {
  return (
    <RouteError error={error} retry={retry} title="The workspace settings could not be loaded" />
  );
}
